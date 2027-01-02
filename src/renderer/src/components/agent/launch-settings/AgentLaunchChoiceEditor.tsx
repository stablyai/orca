import { useRef, useState, type Ref } from 'react'
import {
  AGENT_LAUNCH_CHOICE_KEYS,
  type AgentModelOptionChoices,
  type AgentChoicePatch
} from '../../../../../shared/agent-launch/choices/agent-launch-choices'
import type { AgentLaunchSettingsMutation } from '#shared/agent-launch/choices/agent-launch-settings'
import { AgentDefaultArgsInput } from './AgentLaunchDefaultsEditor'
import { AgentPermissionMenu } from './AgentPermissionMenu'
import type { AgentPermissionChoiceRow } from './agent-permission-choice-row'
import { agentModelChoiceChips } from './agent-model-choice-chips'
import {
  AgentLaunchArgumentsChanged,
  useAgentLaunchFieldWrite,
  useSaveLaunchFieldBeforeWindowClose
} from './use-agent-launch-field-write'
import { reconcileAgentChoiceArgs } from '../../../../../shared/agent-launch/choices/agent-choice-reconciliation'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { useTranslate } from '@/i18n/use-translate'
import { useResetUndo } from '@/components/settings/form-controls/reset-undo'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { AgentChoiceFields } from './AgentChoiceControls'
import { useAgentSettingsModelCatalog } from './use-agent-settings-model-catalog'

type SaveChoices = (
  mutation: Extract<AgentLaunchSettingsMutation, { type: 'launch-choices' }>
) => Promise<void>

function useChoiceDraft(userArgs: string, save: SaveChoices) {
  // A settings publication may change userArgs while the same draft stays mounted.
  const [draft, setDraft] = useState<{ text: string; base: string; rejected?: boolean } | null>(
    null
  )
  const text = draft?.text ?? userArgs
  const base = draft?.base ?? userArgs
  const persist: SaveChoices = async (mutation) => {
    try {
      await save(mutation)
    } catch (error) {
      if (error instanceof AgentLaunchArgumentsChanged) {
        setDraft((current) =>
          current && current.base === mutation.expectedUserArgs
            ? { ...current, base: error.latest, rejected: true }
            : current
        )
      }
      throw error
    }
  }
  return { draft, setDraft, text, base, persist }
}

export function AgentLaunchChoiceEditor({
  agent,
  label,
  choices,
  userArgs,
  permission,
  permissionControlRef,
  save,
  supportsExpectedModel,
  catalogTarget,
  showArguments = true
}: {
  showArguments?: boolean
  /** The host whose models this editor lists; null keeps the release's seed models. */
  catalogTarget: RuntimeClientTarget | null
  agent: TuiAgent
  label: string
  choices: AgentModelOptionChoices | undefined
  userArgs: string
  permission: AgentPermissionChoiceRow | undefined
  permissionControlRef?: Ref<HTMLDivElement>
  supportsExpectedModel: boolean
  save: SaveChoices
}): React.JSX.Element {
  const t = useTranslate()
  const { catalog: liveCatalog, usesSeedModels } = useAgentSettingsModelCatalog(
    agent,
    catalogTarget,
    choices?.model
  )
  const menu = useRef({ open: false, committed: false })
  const editorRef = useRef<HTMLDivElement>(null)
  const { draft, setDraft, text, base, persist } = useChoiceDraft(userArgs, save)
  const guarded = agent === 'dsh' && supportsExpectedModel
  const { pending, settled, write } = useAgentLaunchFieldWrite()
  const offerUndo = useResetUndo({
    field: `${agent}:arguments`,
    label: t('auto.components.settings.AgentsPane.cfb3f35775', 'Arguments'),
    atDefault: text === ''
  })
  const writeArgs = (raw: string, onSaved?: () => void, expected = base): void =>
    write(
      JSON.stringify([null, raw]),
      () =>
        persist({
          type: 'launch-choices',
          agent,
          userArgs: raw,
          ...(guarded ? { expectedUserArgs: expected } : {})
        }),
      onSaved
    )
  const saveArgs = (raw: string, reason?: 'blur' | 'enter'): void => {
    if (raw === userArgs.trim()) {
      setDraft(null)
      return
    }
    // A blur after dismissing the menu must not resubmit a rejected draft.
    if (!draft?.rejected || reason === 'enter') {
      writeArgs(raw, () => setDraft((current) => (current === draft ? null : current)))
    }
  }
  useSaveLaunchFieldBeforeWindowClose(
    text,
    () => {
      // A reset or a picked choice still saving already replaces this text.
      if (!pending) {
        saveArgs(text.trim())
      }
    },
    settled
  )
  const resetArgs = (): void => {
    const previous = text.trim()
    writeArgs('', () => {
      setDraft(null)
      if (previous) {
        offerUndo(() => writeArgs(previous, undefined, ''))
      }
    })
  }
  const onOpenChange = (open: boolean): void => {
    if (!open && !menu.current.committed) {
      saveArgs(text.trim())
    }
    menu.current = { open, committed: false }
  }
  const commit = (patch: AgentChoicePatch, raw = text): string => {
    menu.current.committed = true
    const result = reconcileAgentChoiceArgs({
      agent,
      choices: { ...choices, permissionMode: permission?.choice },
      userArgs: raw,
      mode: 'choice-edit',
      keys: AGENT_LAUNCH_CHOICE_KEYS,
      patch
    })
    // Another client may have changed this text since it was read, so send only an edited one.
    const edited = draft === null && raw === userArgs ? undefined : raw
    setDraft(edited === undefined ? null : { text: edited, base })
    const mutation = {
      type: 'launch-choices' as const,
      agent,
      patch,
      ...(edited !== undefined ? { userArgs: edited } : {}),
      ...(guarded && edited !== undefined ? { expectedUserArgs: base } : {}),
      ...(agent === 'dsh' && patch.options?.effort !== undefined
        ? { expectedModel: choices?.model ?? null }
        : {})
    }
    write(
      JSON.stringify(mutation),
      () => persist(mutation),
      () => setDraft((current) => (current?.text === edited ? null : current))
    )
    return result.userArgs
  }
  const chips = agentModelChoiceChips(
    agent,
    label,
    {
      ...choices,
      ...(!permission?.argsSetPermission && permission?.choice
        ? { permissionMode: permission.choice }
        : {})
    },
    commit
  )
  return (
    <div
      ref={editorRef}
      className="space-y-3"
      onBlur={(event) => {
        if (!menu.current.open && !event.currentTarget.contains(event.relatedTarget)) {
          saveArgs(text.trim())
        }
      }}
    >
      <div className="space-y-2">
        <AgentChoiceFields
          agent={agent}
          value={choices}
          disabled={pending}
          layout="rows"
          liveCatalog={liveCatalog}
          usesSeedModels={usesSeedModels}
          onOpenChange={onOpenChange}
          optionIds={agent === 'dsh' && !supportsExpectedModel ? [] : ['effort']}
          onSelect={(patch) => commit(patch)}
        />
        {permission ? (
          <div ref={permissionControlRef}>
            <AgentPermissionMenu
              agentId={agent}
              label={label}
              layout="row"
              disabled={pending}
              onOpenChange={onOpenChange}
              permission={{
                ...permission,
                onSelect: (permissionMode) => commit({ permissionMode })
              }}
            />
          </div>
        ) : null}
      </div>
      {showArguments ? (
        <AgentDefaultArgsInput
          defaultArgs=""
          argsOverride={text}
          disabled={pending}
          onDraftChange={(value) => setDraft(value === userArgs ? null : { text: value, base })}
          containsFocus={(target) =>
            menu.current.open ||
            (target instanceof Node && Boolean(editorRef.current?.contains(target)))
          }
          onDiscardArgs={text === userArgs ? undefined : () => setDraft(null)}
          choiceChips={chips}
          note={
            permission?.argsSetPermission
              ? t(
                  'settings.agents.permissionArgsTerminalOnly',
                  'These arguments may set {{agent}} permissions, so Orca adds no CLI flag. Chats use Permissions above.',
                  { agent: label }
                )
              : undefined
          }
          onSaveArgs={saveArgs}
          onResetArgs={resetArgs}
        />
      ) : null}
    </div>
  )
}
