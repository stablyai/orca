import { AgentChoiceFields } from '../agent/launch-settings/AgentChoiceControls'
import { useAgentSettingsModelCatalog } from '../agent/launch-settings/use-agent-settings-model-catalog'
import {
  useCallback,
  useId,
  useMemo,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type { TerminalQuickCommand } from '../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { listedAgentIds } from '../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import {
  isTerminalAgentQuickCommand,
  supportsTerminalAgentQuickCommand
} from '../../../../shared/terminal/quick-commands/terminal-quick-commands'
import type { TerminalQuickCommandBodySize } from '../../../../shared/terminal/quick-commands/terminal-quick-command-prompt-limit'
import { formatFileSize } from '../../../../shared/text/format-bytes'
import { Label } from '@/components/ui/label'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { agentDetectionTargetForHost } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { NewTabAgentMenuModel } from '../agent/launch-menu/new-tab-agent-menu-model'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { getTerminalQuickCommandAgentOptions } from './terminal-quick-command-agent-options'
import type { TerminalQuickCommandDialogDraftMemory } from './terminal-quick-command-dialog-draft'
import { TerminalQuickCommandAppendEnterSwitch } from './TerminalQuickCommandAppendEnterSwitch'

const QUICK_COMMAND_AGENT_OPTIONS = getTerminalQuickCommandAgentOptions()
// Why: long pastes are the common way to hit the cap, so the count appears before Save disables.
const BODY_LENGTH_COUNTER_THRESHOLD = 0.8

type TerminalQuickCommandContentSectionProps = {
  open: boolean
  hostId?: ExecutionHostId
  disabled: boolean
  draft: TerminalQuickCommand
  isAgentAction: boolean
  selectedAgent: TuiAgent
  attempted: boolean
  bodySize: TerminalQuickCommandBodySize
  draftMemoryRef: MutableRefObject<TerminalQuickCommandDialogDraftMemory>
  setDraft: Dispatch<SetStateAction<TerminalQuickCommand>>
  toggleAppendEnter: () => void
}

function getBodyLengthLabel(
  bodySize: TerminalQuickCommandBodySize,
  t: Translate = translate,
  intlLocale: string = getIntlLocale()
): string {
  if (bodySize.unit === 'bytes') {
    return t(
      'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.size_count',
      '{{value0}} / {{value1}}',
      { value0: formatFileSize(bodySize.used), value1: formatFileSize(bodySize.max) }
    )
  }
  return t(
    'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.length_count',
    '{{value0}} / {{value1}} characters',
    {
      value0: bodySize.used.toLocaleString(intlLocale),
      value1: bodySize.max.toLocaleString(intlLocale)
    }
  )
}

function getBodyRefusalLabel(belowCurrentPromptCap: boolean, t: Translate = translate): string {
  return belowCurrentPromptCap
    ? t(
        'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.prompt_over_host_limit',
        'Too long for this host. Update Orca on the host to save longer prompts.'
      )
    : t(
        'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.length_over_limit',
        'Too long to save.'
      )
}

export function TerminalQuickCommandContentSection({
  open,
  hostId,
  disabled,
  draft,
  isAgentAction,
  selectedAgent,
  attempted,
  bodySize,
  draftMemoryRef,
  setDraft,
  toggleAppendEnter
}: TerminalQuickCommandContentSectionProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  useUiLanguageRevision()
  const disabledTuiAgents = useAppStoreKey('settings', (settings) => settings?.disabledTuiAgents)
  const detectionTarget = useMemo(
    () =>
      !open || !isAgentAction
        ? undefined
        : (agentDetectionTargetForHost(hostId) ?? { kind: 'local' as const }),
    [open, isAgentAction, hostId]
  )
  const { catalog, usesSeedModels } = useAgentSettingsModelCatalog(
    selectedAgent,
    detectionTarget?.kind === 'runtime'
      ? { kind: 'environment', environmentId: detectionTarget.environmentId }
      : detectionTarget?.kind === 'local'
        ? { kind: 'local' }
        : null,
    isTerminalAgentQuickCommand(draft) ? draft.model : undefined
  )
  const detection = useDetectedAgents(detectionTarget, 'enabled')
  const readyAgentIds = useMemo(
    () => new Set(listedAgentIds({ detected: detection.detectedIds, disabled: disabledTuiAgents })),
    [detection.detectedIds, disabledTuiAgents]
  )
  const unsupportedLabel = t(
    'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.026cfb232a',
    'Does not support prompt commands'
  )
  const unreadyReason = detection.detectedIds === null ? 'check-failed' : 'not-installed'
  const entries = useMemo<AgentPickerEntry[]>(() => {
    const built = QUICK_COMMAND_AGENT_OPTIONS.map(({ id, label }): AgentPickerEntry => {
      const supported = supportsTerminalAgentQuickCommand(id)
      const ready = supported && readyAgentIds.has(id)
      return {
        agent: id,
        label,
        description: supported ? undefined : unsupportedLabel,
        rows: [
          ready
            ? { agent: id, kind: 'cli', executionHostId: hostId }
            : {
                agent: id,
                kind: 'chat-unavailable',
                reason: unreadyReason,
                executionHostId: hostId
              }
        ],
        surfaces: supported ? ['terminal'] : [],
        defaultSurface: 'terminal',
        terminal: {},
        structured: {},
        catalog: { origin: 'unknown' }
      }
    })
    return [
      ...built.filter((entry) => readyAgentIds.has(entry.agent) && entry.surfaces.length > 0),
      ...built.filter((entry) => !readyAgentIds.has(entry.agent) || entry.surfaces.length === 0)
    ]
  }, [readyAgentIds, unsupportedLabel, hostId, unreadyReason])
  const detectionLoading =
    detectionTarget !== undefined &&
    detection.detectedIds === null &&
    !detection.detectionFailed &&
    !detection.needsServerUpdate
  const pickerModel = useMemo<NewTabAgentMenuModel>(
    () =>
      detectionLoading
        ? { state: 'loading', placeholderCount: 2 }
        : {
            state: 'settled',
            rows: entries.flatMap((entry) => entry.rows),
            detection
          },
    [detectionLoading, entries, detection]
  )
  const selectAgent = useCallback(
    (nextAgent: TuiAgent) => {
      draftMemoryRef.current = { ...draftMemoryRef.current, agent: nextAgent }
      setDraft((current) =>
        isTerminalAgentQuickCommand(current)
          ? current.agent === nextAgent
            ? current
            : { ...current, agent: nextAgent, model: undefined, effort: undefined }
          : current
      )
    },
    [draftMemoryRef, setDraft]
  )
  const commandText = isTerminalAgentQuickCommand(draft) ? draft.prompt : draft.command
  const empty = attempted && !commandText.trim()
  const bodyTooLong = bodySize.used > bodySize.max
  const showBodyLength = bodySize.used >= bodySize.max * BODY_LENGTH_COUNTER_THRESHOLD
  const lengthId = useId()
  const refusalId = useId()
  const describedBy =
    [showBodyLength ? lengthId : null, bodyTooLong || empty ? refusalId : null]
      .filter(Boolean)
      .join(' ') || undefined
  // Why: the frame header is a plain span, so the textarea carries the accessible name itself.
  const commandFieldLabel = isAgentAction
    ? t('auto.components.terminal.quick.commands.TerminalQuickCommandDialog.dc921c17ee', 'Prompt')
    : t(
        'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.command_label',
        'Command'
      )

  return (
    <div className="space-y-3">
      {/* Why: action changes add/remove agent-only fields; animating rows here
          keeps the fixed dialog from snapping between content heights. */}
      <div
        className={cn(
          'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none',
          isAgentAction ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
        )}
        aria-hidden={!isAgentAction}
        inert={!isAgentAction}
      >
        <div className="min-h-0">
          <div
            className={cn(
              'space-y-2 px-1 pt-1 pb-1 transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none',
              isAgentAction
                ? 'translate-y-0 opacity-100 delay-200'
                : '-translate-y-1 opacity-0 delay-0'
            )}
          >
            <Label>
              {t(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.0adba8fa0c',
                'Agent'
              )}
            </Label>
            <AgentLaunchPicker
              model={pickerModel}
              entries={entries}
              agent={selectedAgent}
              emptyLabel={t(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.346d409ab2',
                'Choose agent'
              )}
              setupDisabled
              disabled={disabled || !isAgentAction}
              onPick={selectAgent}
            />
            {isTerminalAgentQuickCommand(draft) && (
              <AgentChoiceFields
                agent={draft.agent}
                disabled={disabled}
                liveCatalog={catalog}
                usesSeedModels={usesSeedModels}
                optionIds={['effort']}
                value={{
                  model: draft.model,
                  options: draft.effort ? { effort: draft.effort } : undefined
                }}
                onSelect={(patch) =>
                  setDraft((current) =>
                    isTerminalAgentQuickCommand(current)
                      ? patch.model !== undefined
                        ? { ...current, model: patch.model ?? undefined, effort: undefined }
                        : { ...current, effort: patch.options?.effort ?? undefined }
                      : current
                  )
                }
              />
            )}
          </div>
        </div>
      </div>

      {/* Why: the textarea drops its own ring, so the frame carries the focus state. */}
      <div
        className={cn(
          'overflow-hidden rounded-md border border-border bg-[var(--editor-surface)] transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
          (bodyTooLong || empty) &&
            'border-destructive ring-destructive/20 focus-within:border-destructive focus-within:ring-destructive/20 dark:ring-destructive/40 dark:focus-within:ring-destructive/40'
        )}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/70 px-3 py-2">
          <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            {commandFieldLabel}
          </span>
          {isAgentAction ? (
            <span className="min-w-0 text-2xs text-muted-foreground">
              {t(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.agent_toolbar_hint',
                'Supports /goal, skills, paths'
              )}
            </span>
          ) : null}
        </div>

        {empty ? (
          <p id={refusalId} role="alert" className="px-3 pt-2 text-xs text-destructive">
            {t('forms.required', 'This field is required.')}
          </p>
        ) : null}
        <textarea
          value={commandText}
          aria-label={commandFieldLabel}
          aria-invalid={bodyTooLong || empty || undefined}
          aria-describedby={describedBy}
          onChange={(event) => {
            const text = event.target.value
            draftMemoryRef.current = isAgentAction
              ? {
                  ...draftMemoryRef.current,
                  agentPrompt: text
                }
              : {
                  ...draftMemoryRef.current,
                  terminalCommand: text
                }
            setDraft((current) =>
              isTerminalAgentQuickCommand(current)
                ? { ...current, prompt: text }
                : { ...current, command: text }
            )
          }}
          placeholder={
            isAgentAction
              ? t(
                  'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.577a342c7d',
                  'Ask the agent to investigate this workspace'
                )
              : t(
                  'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.79af0c0841',
                  'npm run dev'
                )
          }
          spellCheck={isAgentAction}
          rows={14}
          className={cn(
            'h-[clamp(8rem,calc(90dvh-26rem),21rem)] min-h-28 w-full resize-y border-0 bg-transparent px-3.5 py-3 text-sm outline-none focus-visible:ring-0',
            !isAgentAction && 'font-mono text-[13px]'
          )}
        />

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border bg-muted/50 px-3 py-2">
          {!isTerminalAgentQuickCommand(draft) ? (
            <TerminalQuickCommandAppendEnterSwitch
              appendEnter={draft.appendEnter}
              onToggle={toggleAppendEnter}
              compact
            />
          ) : (
            <span className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.agent_footer_hint',
                'Multi-line prompts are fine — keep them focused.'
              )}
            </span>
          )}
          {showBodyLength ? (
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-2xs">
              {/* Why static text in the alert: a live count would re-announce on every keystroke. */}
              {bodyTooLong ? (
                <span id={refusalId} role="alert" className="text-destructive">
                  {getBodyRefusalLabel(bodySize.olderHostCap, t)}
                </span>
              ) : null}
              <span
                id={lengthId}
                className={cn(
                  'tabular-nums',
                  bodyTooLong ? 'text-destructive' : 'text-muted-foreground'
                )}
              >
                {getBodyLengthLabel(bodySize, t, intlLocale)}
              </span>
            </span>
          ) : (
            <span className="min-w-0 text-2xs text-muted-foreground">
              {t(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.resize_hint',
                'Drag corner to resize'
              )}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
