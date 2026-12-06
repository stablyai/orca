import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { normalizeAgentSessionConversationName } from '../../../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import {
  structuredAgentSessionHostCapabilityState,
  supportsStructuredAgentSessionRename
} from '../host-capabilities/structured-agent-session-host-support'
import { STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  structuredAgentSessionTargetForHost,
  structuredAgentSessionOwnerForTab,
  legacyStructuredChatRenameOwner,
  executionHostIdForStructuredTarget
} from '../session-ownership/structured-agent-session-owner'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { sendTabChangeToLayoutOwner } from '@/store/terminals/tabs/presentation/tab-change-through-layout-owner'
import {
  captureStructuredChatRename,
  type StructuredChatRenameStop
} from './structured-chat-rename-action'

type RenameResult = { name: string | null; applied: boolean }

/** How one rename ended, logged without the name, session or host. */
type RenameOutcome =
  | 'success'
  | StructuredChatRenameStop
  | 'missing-target'
  | 'rename-unsupported'
  | 'capability-unknown'
  | 'rpc-error'
  | 'empty-name'

// The user closed the chat's tab or renamed it again: nothing to tell them.
const userStopped = (outcome: RenameOutcome | null): boolean =>
  outcome === 'superseded' || outcome === 'tab-closed'

const toldOlderHosts = new WeakMap<() => AppState, Set<string>>()

/**
 * Names a chat on the host that owns it: the one name Session History, tabs, sidebars and phones
 * read, so it outlives the tab. A host too old to store it keeps the name on this window's tab, as
 * before names were saved there.
 */
export async function renameStructuredChatTab(
  get: () => AppState,
  tab: Tab,
  title: string | null,
  opts: { recordInteraction?: boolean } | undefined,
  keepOnTab: () => void,
  action = captureStructuredChatRename(get, tab)
): Promise<void> {
  let outcome: RenameOutcome
  try {
    outcome = await submitRename(get, tab, title, opts, keepOnTab, action)
  } finally {
    action.finish()
  }
  tellRenameOutcome(get, outcome, action.owner)
  const detail = { outcome, target: action.target?.kind ?? 'none' }
  if (outcome === 'success' || userStopped(outcome)) {
    console.info('[structured-chat-rename] outcome', detail)
  } else {
    console.warn('[structured-chat-rename] outcome', detail)
  }
}

async function submitRename(
  get: () => AppState,
  tab: Tab,
  title: string | null,
  opts: { recordInteraction?: boolean } | undefined,
  keepOnTab: () => void,
  action: ReturnType<typeof captureStructuredChatRename>
): Promise<RenameOutcome> {
  const loaded = action.stopped()
  if (loaded) {
    return loaded
  }
  const { target } = action
  const support = target
    ? await structuredAgentSessionHostCapabilityState(
        target,
        STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY
      )
    : null
  const checked = action.stopped()
  if (checked) {
    return checked
  }
  if (!target || support !== 'supported') {
    if (!action.aliasCurrent()) {
      // Another edit relabelled the tab meanwhile; keeping this name would undo it.
      return 'stale-action'
    }
    keepOnTab()
    return !target
      ? 'missing-target'
      : support === 'unknown'
        ? 'capability-unknown'
        : 'rename-unsupported'
  }
  const name = normalizeAgentSessionConversationName(title)
  if (name === null) {
    // Clearing would leave the chat with no name for good: naming runs once, on the first message.
    toast.error(translate('components.tab.bar.chatRename.empty', "A chat name can't be empty"))
    return 'empty-name'
  }
  if (opts?.recordInteraction !== false) {
    get().recordFeatureInteraction?.('terminal-tabs')
  }
  try {
    await callRuntimeRpc<RenameResult>(target, 'agentSession.rename', {
      sessionId: tab.entityId,
      name
    })
  } catch (error) {
    console.warn('[structured-chat-rename] rename failed', error)
    if (!userStopped(action.stopped())) {
      toast.error(translate('components.tab.bar.chatRename.failed', "Couldn't rename this chat"))
    }
    return 'rpc-error'
  }
  // The host has the name; only the tab's own copy is left to settle.
  if (action.stopped()) {
    return 'success'
  }
  if (action.retainAlias) {
    if (action.aliasCurrent()) {
      get().setTabCustomLabel(tab.id, name, { recordInteraction: false })
    }
    return 'success'
  }
  await dropLegacyAlias(
    get,
    tab,
    tab.customLabel ?? null,
    executionHostIdForStructuredTarget(target),
    structuredAgentSessionOwnerForTab,
    action.current
  )
  return 'success'
}

/** A rename that changed nothing, or only this window's tab, must not pass for a saved name. */
function tellRenameOutcome(
  get: () => AppState,
  outcome: RenameOutcome,
  owner: string | undefined
): void {
  if (outcome === 'stale-action') {
    toast.error(translate('components.tab.bar.chatRename.failed', "Couldn't rename this chat"))
  } else if (outcome === 'capability-unknown') {
    toast.warning(
      translate(
        'components.tab.bar.chatRename.notSaved',
        "Couldn't save this chat's name on its host"
      ),
      {
        description: translate(
          'components.tab.bar.chatRename.notSavedUnreachable',
          "Orca couldn't reach the host. Rename the chat again once it's connected."
        )
      }
    )
  } else if (outcome === 'rename-unsupported' && owner) {
    // Once per host: an older host keeps every rename on the tab, as it always has.
    let told = toldOlderHosts.get(get)
    if (!told) {
      told = new Set()
      toldOlderHosts.set(get, told)
    }
    if (!told.has(owner)) {
      told.add(owner)
      toast.info(
        translate('components.tab.bar.chatRename.windowOnly', 'Renamed in this window only'),
        {
          description: translate(
            'components.tab.bar.chatRename.windowOnlyOlderHost',
            "This chat's host runs an Orca version that can't save chat names, so other windows and devices keep the old name."
          )
        }
      )
    }
  }
}

/**
 * Uploads a tab rename this window saved before names lived on the host. The host takes it only
 * while the chat still has Orca's own name, so a later rename from any window wins; either way the
 * host's name is the chat's name from then on and the tab stops carrying its own.
 */
export async function uploadLegacyStructuredChatRename(
  get: () => AppState,
  tab: Tab,
  alias: string,
  name: string
): Promise<boolean> {
  const target = structuredAgentSessionTargetForHost(legacyStructuredChatRenameOwner(get(), tab))
  if (!target || !(await supportsStructuredAgentSessionRename(target))) {
    return false
  }
  try {
    await callRuntimeRpc<RenameResult>(target, 'agentSession.rename', {
      sessionId: tab.entityId,
      name,
      legacyAlias: true
    })
  } catch (error) {
    console.warn('[structured-chat-rename] legacy rename upload failed', error)
    return false
  }
  return dropLegacyAlias(
    get,
    tab,
    alias,
    executionHostIdForStructuredTarget(target),
    legacyStructuredChatRenameOwner
  )
}

/** Clears the tab's own name only if it is still the one the host just answered for. */
async function dropLegacyAlias(
  get: () => AppState,
  tab: Tab,
  alias: string | null,
  owner: string,
  ownerForTab = structuredAgentSessionOwnerForTab,
  isCurrent = () => true
): Promise<boolean> {
  if (alias === null) {
    return true
  }
  const state = get()
  const matches = () => {
    const latest = get()
    const current = latest.unifiedTabsByWorktree[tab.worktreeId]?.find(
      (entry) => entry.id === tab.id
    )
    return (
      isCurrent() &&
      current?.contentType === 'agent-session' &&
      current.entityId === tab.entityId &&
      current.customLabel === alias &&
      ownerForTab(latest, current) === owner
    )
  }
  if (!matches()) {
    return true
  }
  const clear = () => {
    if (matches()) {
      get().setTabCustomLabel(tab.id, null, { recordInteraction: false })
    }
  }
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    clear()
    return true
  }
  return new Promise((resolve) => {
    if (
      !sendTabChangeToLayoutOwner(
        state,
        tab,
        (id) => ({
          type: 'renameTab',
          tabId: id,
          kind: 'custom',
          title: null,
          expected: { entityId: tab.entityId, executionHostId: owner, customTitle: alias }
        }),
        () => {
          clear()
          resolve(true)
        },
        {
          shown: () => {
            clear()
            resolve(true)
          },
          refused: () => resolve(false)
        }
      )
    ) {
      clear()
      resolve(true)
    }
  })
}
