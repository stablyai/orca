import type { StepEffort } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import type { ReactNode, RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import type {
  AgentPickerDraft,
  AgentPickerDraftOwner,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { switchSurface } from './agent-model-own-draft'
import type { AgentPickerChoice } from '../agent-picker-search-rows'
import type { AgentModelPickerRow } from '../AgentModelPickerSection'
import { AgentModelPickerSetup } from '../AgentModelPickerSetup'

/** The row the card is for. */
export function agentModelCardRow(
  rows: readonly AgentModelPickerRow[],
  highlight: { lit: string | undefined; before: string | undefined },
  beside: boolean
): AgentModelPickerRow | undefined {
  const picked = rows.find((row) => row.current)
  // Under the list, the setup is reached across other rows, so it stays the picked model's.
  if (!beside) {
    return picked
  }
  const lit = rows.find((row) => row.key === highlight.lit)
  // "More" keeps the previous card. An agent heading only represents a model when folded over the pick.
  const candidate =
    lit?.toggles && !lit.setup ? (rows.find((row) => row.key === highlight.before) ?? picked) : lit
  return candidate?.toggles && !candidate.current ? undefined : candidate
}

/** A bot brings its own model, so there is nothing here to set. */
function BotSetup({
  runsOn,
  usesChatDefault
}: NonNullable<AgentPickerChoice['bot']>): React.JSX.Element {
  const t = useTranslate()
  return (
    <div data-agent-model-setup="" className="flex flex-col gap-1 px-3 py-2.5 text-xs">
      {runsOn ? (
        <div className="flex items-baseline justify-between gap-3">
          <span className="shrink-0">{t('agentPicker.runsOn', 'Runs on')}</span>
          <span className="truncate text-muted-foreground" title={runsOn}>
            {runsOn}
          </span>
        </div>
      ) : null}
      <p className="leading-4 text-muted-foreground">
        {usesChatDefault
          ? t(
              'bots.new.usingChatDefault',
              'Using your chat default. Background runs use your Agents setting.'
            )
          : t('agentPicker.botOwnSettings', 'Model and reasoning are set in each bot’s settings.')}
      </p>
    </div>
  )
}

/** What the card holds for its row, or null when there is nothing to say or set. */
export function agentModelCard({
  row,
  titled,
  panelRef,
  stepEffortRef,
  entry,
  draft,
  draftScope,
  edited,
  disabled,
  onEdit,
  onEnter,
  onLeave,
  onDone
}: {
  row: AgentModelPickerRow | undefined
  /** Off under the list, where the picked row right above already names it. */
  titled: boolean
  stepEffortRef: RefObject<StepEffort | null>
  panelRef: RefObject<HTMLDivElement | null>
  entry: AgentPickerEntry | undefined
  draft: AgentPickerDraft | undefined
  draftScope: AgentPickerDraftOwner
  edited: string | undefined
  disabled: boolean | undefined
  onEdit: (next: AgentPickerDraft) => void
  onEnter: () => void
  onLeave: () => void
  onDone: () => void
}): ReactNode {
  const controls = row?.bot ? (
    <BotSetup {...row.bot} />
  ) : row && entry && draft && entry.surfaces.length > 0 ? (
    <AgentModelPickerSetup
      stepEffortRef={stepEffortRef}
      draftScope={draftScope}
      selected={row.current || row.key === edited}
      entry={entry}
      draft={draft}
      disabled={disabled}
      onEdit={(edit) => onEdit(applyAgentPickerEdit(entry, draft, edit))}
      onSurface={(surface) => onEdit(switchSurface(entry, draft, surface))}
      onDone={onDone}
    />
  ) : null
  if (!row || !controls) {
    return null
  }
  return (
    <div
      ref={panelRef}
      onPointerEnter={onEnter}
      onPointerLeave={(event) => {
        if (!event.buttons && !event.currentTarget.contains(document.activeElement)) {
          onLeave()
        }
      }}
    >
      {/* Its row can be scrolled away, or give way to a row that sets nothing. */}
      {titled ? (
        <div className="flex h-9 items-center gap-2 border-b border-border px-3 text-[13px] font-medium">
          {row.icon}
          <span className="min-w-0 truncate" title={row.label}>
            {row.label}
          </span>
        </div>
      ) : null}
      {controls}
    </div>
  )
}
