import { useEffect, useEffectEvent, useLayoutEffect, useState } from 'react'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { CollapsePresence } from '@/components/ui/collapse'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  managedRuntimeInstallCard,
  type ManagedRuntimeInstallLayout
} from '@/components/managed-runtime/managed-runtime-install-card'
import {
  useManagedRuntimeInstall,
  type ManagedRuntimeInstallObservation
} from '@/runtime/hosts/installation/use-managed-runtime-install'
import type { ManagedRuntimeInstallState } from '#shared/agent-launch/installation/managed-runtime-install'
import { NativeChatInstallStrip } from './NativeChatInstallStrip'
import {
  useNativeChatTerminalInstall,
  type NativeChatTerminalInstall
} from './use-native-chat-terminal-install'
import {
  NativeChatSignInStrip,
  useAntigravityChatSignInStrip,
  type NativeChatSignInStripState
} from './NativeChatSignInStrip'
import {
  useStructuredAgentSessionAgentCopy,
  useStructuredAgentSessionOwnLogin
} from '../session/status/structured-agent-session-status-hooks'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import type { NativeChatAntigravityAuthTarget } from '../antigravity-auth/native-chat-antigravity-auth'
import type { NativeChatHarnessSwitchControl } from '../session/options/structured/use-native-chat-harness-switch'

export type NativeChatInstallSlotState =
  | { kind: 'none' }
  /** The first status read is out: the composer stays, its sends held until the host answers. */
  | { kind: 'reserved' }
  | {
      kind: 'install'
      observation: Extract<ManagedRuntimeInstallObservation, { kind: 'active' }>
      state: ManagedRuntimeInstallState
      layout: ManagedRuntimeInstallLayout
    }
  /** The agent's own installer, in a terminal on the chat's computer. */
  | {
      kind: 'terminalInstall'
      agent: string
      install: NativeChatTerminalInstall
      layout: ManagedRuntimeInstallLayout
    }

export type NativeChatInstallSlotInstall = Extract<NativeChatInstallSlotState, { kind: 'install' }>
export type NativeChatInstallSlotShown = Extract<
  NativeChatInstallSlotState,
  { kind: 'install' | 'terminalInstall' }
>

/** Install shows in the slot, whichever way this agent installs. */
export function nativeChatInstallShown(
  slot: NativeChatInstallSlotState
): slot is NativeChatInstallSlotShown {
  return slot.kind === 'install' || slot.kind === 'terminalInstall'
}

const NONE: NativeChatInstallSlotState = { kind: 'none' }
const RESERVED: NativeChatInstallSlotState = { kind: 'reserved' }

/** Reserve unknown readiness with an editable composer and held sends; missing runtimes show installation, while read failures leave it alone. */
export function useNativeChatInstallSlot(
  props: Pick<
    NativeChatStructuredViewProps,
    'target' | 'agent' | 'isVisible' | 'sessionId' | 'groupId'
  > & { worktreeId: string | null; startFoundNone: boolean },
  layout: ManagedRuntimeInstallLayout,
  sessionActive: boolean,
  /** The gate follows a pick for the next message, so its send can carry the switch. */
  harnessSwitch: Pick<NativeChatHarnessSwitchControl, 'pendingSwitch'> | null
): {
  /** The agent the slot is about: the pick when there is one, else the chat's own. */
  agent: string
  agentLabel: string
  slot: NativeChatInstallSlotState
  /** The host has the agent, so an older failure row's Install has done its work. */
  agentFound: boolean
  signIn: NativeChatSignInStripState | null
  sendBlockedReason: string | null
  unavailableHint: string | undefined
  /** How Antigravity signs in on its host when the chat runs it or picked it; null otherwise. */
  antigravityAuth: NativeChatAntigravityAuthTarget | null
} {
  const t = useTranslate()
  const ownLogin = useStructuredAgentSessionOwnLogin(props.sessionId, props.target)
  const installAgent = harnessSwitch?.pendingSwitch?.agent ?? props.agent
  const agentLabel = structuredAgentLabel(installAgent)
  const observation = useManagedRuntimeInstall(props.target, installAgent, props.isVisible)
  const ownCommand = useAgentCopyOwnCommand(
    props.agent,
    useStructuredAgentSessionAgentCopy(props.sessionId, props.target),
    props.target
  )
  const hasCopyCommand = ownCommand && installAgent === props.agent
  const { agentFound, install: terminalInstall } = useNativeChatTerminalInstall({
    target: props.target,
    agent: installAgent,
    agentLabel,
    worktreeId: props.worktreeId,
    groupId: props.groupId,
    isVisible: props.isVisible,
    startFoundNone: props.startFoundNone,
    // The running session is the chat's own agent; it doesn't vouch for a picked one.
    covered:
      hasCopyCommand ||
      observation.kind !== 'inactive' ||
      (sessionActive && installAgent === props.agent),
    layout
  })
  const slot: NativeChatInstallSlotState = hasCopyCommand
    ? NONE
    : terminalInstall
      ? { kind: 'terminalInstall', agent: installAgent, install: terminalInstall, layout }
      : nativeChatInstallSlotState(observation, layout)
  const signInForPick = chatTakesAntigravitySignIn({
    agent: installAgent,
    visible: props.isVisible,
    ownCommand: hasCopyCommand
  })
  // The chat's own Antigravity keeps its auth chip and recovery rows while another agent is picked.
  const antigravity =
    signInForPick ||
    chatTakesAntigravitySignIn({
      agent: props.agent,
      visible: props.isVisible,
      ownCommand
    })
  // Advisory, as the host's other verdicts: a login agy gets elsewhere isn't seen at once.
  const signIn = useAntigravityChatSignInStrip(
    signInForPick && slot.kind === 'none' ? props.target : null,
    installAgent,
    // The running session is the chat's own agent; it doesn't vouch for a picked one.
    sessionActive && installAgent === props.agent
  )
  const unavailableHint =
    slot.kind === 'install'
      ? managedRuntimeInstallCard(slot.state, agentLabel, slot.layout, undefined, t).title
      : terminalInstall?.card.title
  return {
    agent: installAgent,
    agentLabel,
    slot,
    agentFound:
      agentFound ||
      (observation.kind === 'active' &&
        observation.snapshot.kind === 'known' &&
        observation.snapshot.state.source !== null),
    signIn,
    sendBlockedReason: unavailableHint ?? installSlotSendBlockedReason(slot, agentLabel, t),
    unavailableHint:
      unavailableHint ??
      (isBotGroupMemberSession(props.sessionId)
        ? t('components.native-chat.groupMember.sendInRoom', 'Send messages in the group chat.')
        : undefined),
    antigravityAuth: antigravity ? { host: props.target, ownLogin } : null
  }
}

/** Only a chat that runs agy signs in to Antigravity: never a copy with its own Command, which
 *  runs neither Orca's agy nor the host's. */
export function chatTakesAntigravitySignIn(args: {
  agent: string
  visible: boolean
  ownCommand: boolean
}): boolean {
  return args.agent === 'antigravity' && args.visible && !args.ownCommand
}

/** Whether this computer's chat runs as an agent copy with a Command of its own, which the host
 *  starts as it does an agent's own Command, so Orca's runtime is not needed. */
export function useAgentCopyOwnCommand(
  agent: string,
  copyId: string | null,
  target: RuntimeClientTarget
): boolean {
  return useAppStoreKey('settings', (settings) => {
    const copy = copyId && target.kind === 'local' ? findAgentCopy(settings, copyId) : undefined
    return Boolean(copy?.command && copy.agent === agent)
  })
}

/** An agent Orca downloads needs an install until the host reports one. */
export function nativeChatInstallSlotState(
  observation: ManagedRuntimeInstallObservation,
  layout: ManagedRuntimeInstallLayout
): NativeChatInstallSlotState {
  if (observation.kind === 'inactive') {
    return NONE
  }
  if (observation.kind === 'pending') {
    return RESERVED
  }
  const { snapshot } = observation
  if (snapshot.kind === 'readFailed') {
    return NONE
  }
  if (snapshot.kind === 'unknown') {
    return RESERVED
  }
  return snapshot.state.source === null
    ? { kind: 'install', observation, state: snapshot.state, layout }
    : NONE
}

/** Send stays held until the host says it can run this agent. */
function installSlotSendBlockedReason(
  slot: NativeChatInstallSlotState,
  agentLabel: string,
  t: Translate = translate
): string | null {
  return slot.kind === 'none'
    ? null
    : t(
        'components.native-chat.install.checking',
        'Checking whether {{agent}} is ready on this host…',
        { agent: agentLabel }
      )
}

type ActiveInstallStrip =
  | { kind: 'install'; slot: NativeChatInstallSlotShown; agentLabel: string }
  | { kind: 'signIn'; state: NativeChatSignInStripState; agentLabel: string }

/** Setup stays reachable whenever the empty pane is not showing the hero. */
export function NativeChatInstallSlot(props: {
  install: {
    slot: NativeChatInstallSlotState
    signIn: NativeChatSignInStripState | null
    agentLabel: string
  }
  /** A new bot's setup card offers the install and the sign-in itself. */
  inCard?: boolean
}): React.JSX.Element | null {
  const { slot, signIn, agentLabel } = props.install
  // A bot's setup card offers only the agents Orca downloads.
  const active: ActiveInstallStrip | null =
    props.inCard && slot.kind !== 'terminalInstall'
      ? null
      : nativeChatInstallShown(slot) && slot.layout === 'strip'
        ? { kind: 'install', slot, agentLabel }
        : signIn && !props.inCard
          ? { kind: 'signIn', state: signIn, agentLabel }
          : null
  const [strip, setStrip] = useState({ present: active !== null, animateArrival: false })
  if (active !== null && !strip.present) {
    setStrip({ present: true, animateArrival: true })
  }

  // Return null while idle so the tray stack remains the composer's direct sibling.
  if (!strip.present) {
    return null
  }
  return (
    <InstallSlotCollapse
      active={active}
      animateOnMount={strip.animateArrival}
      onCloseEnd={() => setStrip({ present: false, animateArrival: false })}
    />
  )
}

function InstallSlotCollapse({
  active,
  animateOnMount,
  onCloseEnd
}: {
  active: ActiveInstallStrip | null
  animateOnMount: boolean
  onCloseEnd: () => void
}): React.JSX.Element {
  const closing = active === null
  const closeEnd = useEffectEvent(onCloseEnd)
  const [ready, setReady] = useState(!animateOnMount)
  useLayoutEffect(() => {
    if (!ready) {
      setReady(true)
    }
  }, [ready])
  useEffect(() => {
    if (!closing) {
      return
    }
    const timer = window.setTimeout(() => closeEnd(), 220)
    return () => window.clearTimeout(timer)
  }, [closing])
  return (
    <div className="min-h-0 shrink bg-chat-pane">
      <CollapsePresence value={ready ? active : null}>
        {(shown) => (
          <div className="mx-auto w-full max-w-(--chat-content-max-width) px-3 pt-2 pb-1 sm:px-4">
            {shown.kind === 'install' ? (
              <NativeChatInstallStrip slot={shown.slot} agentLabel={shown.agentLabel} />
            ) : (
              <NativeChatSignInStrip state={shown.state} agentLabel={shown.agentLabel} />
            )}
          </div>
        )}
      </CollapsePresence>
    </div>
  )
}
