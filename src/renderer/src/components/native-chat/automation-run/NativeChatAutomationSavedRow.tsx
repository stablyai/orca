import { useChatMemberReason } from '@/lib/bots/use-bot-member-limit'
import { useRef } from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { openBotAutomation } from '@/components/bots/automations/bot-automation-open'
import { botAutomationWhen } from '@/components/bots/automations/bot-automation-when'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { launchModelLabel } from '@/components/agent/agent-launch-model-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { HostStructuredAgentsStatuses } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { webhookResultsTo, webhookUnknownBotName } from '@/components/bots/webhooks/webhook-copy'
import { automationHookId } from '#shared/automation-event-triggers'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { automationRowMark } from '#shared/automations/automation-chat-row'
import { useAutomationRunWording } from './automation-run-wording'
import {
  useNativeChatVisualOwner,
  type NativeChatVisualOwner
} from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useNativeChatDisclosure } from '../messages/disclosure/native-chat-disclosure-store'
import { NativeChatAutomationCardDetails } from '../NativeChatAutomationCardDetails'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { NativeChatAutomationRowFrame, ROW_NOTE } from './NativeChatAutomationRowFrame'
import { RUN_LINK_BUTTON } from './automation-run-link-button'
import { NativeChatWebhookSetupCard } from './NativeChatWebhookSetupCard'

// Every automation card in a chat shares this prefix, so opening one closes the rest.
const AUTOMATION_CARD_DISCLOSURE = 'automation-card:'

type AutomationSaved = NonNullable<NativeChatMessage['automationSaved']>

function results(saved: AutomationSaved): string {
  return saved.resultsTo === undefined
    ? translate('components.native-chat.automationSaved.resultsInRuns', 'results in each run')
    : webhookResultsTo(saved.resultsTo)
}

/** "on Codex · gpt-6.1-terra" for a bot automation on its own agent; nothing on the bot's. */
function ownAgent(
  saved: AutomationSaved,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): string | null {
  const setup = saved.agentSetup
  if (!setup) {
    return null
  }
  const name = [
    botAgentLabel(setup.agent, executionHostId, statuses),
    launchModelLabel(setup.agent, setup.launch?.model)
  ]
    .filter(Boolean)
    .join(' · ')
  return translate('components.native-chat.automationSaved.onAgent', 'on {{name}}', { name })
}

/** Adds "Change “<name>” so that " to this chat's unsent message, with the caret after it. */
function draftChangeInChat(owner: NativeChatVisualOwner, name: string): void {
  requestNativeChatComposerFocus(owner.tabId ?? structuredAgentSessionTabId(owner.sessionId), {
    append: translate(
      'components.native-chat.automationSaved.editDraft',
      'Change “{{name}}” so that ',
      {
        name
      }
    )
  })
}

/** The automation this chat's agent created or edited, as its row: what it saved; opens in place to
 *  its live settings. */
export function NativeChatAutomationSavedRow({
  saved,
  timestamp,
  disclosureId
}: {
  saved: AutomationSaved
  timestamp: number | null
  /** The transcript row's id, so the row stays open while it scrolls out of view. */
  disclosureId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const owner = useNativeChatVisualOwner()
  const executionHostId = owner ? getRuntimeTargetHostId(owner.target) : undefined
  const { revision, statuses } = useHostAgentCatalogRevision(executionHostId)
  const { automation } = saved
  const { open, setOpen } = useNativeChatDisclosure(
    disclosureId === undefined ? undefined : `${AUTOMATION_CARD_DISCLOSURE}${disclosureId}`,
    false,
    AUTOMATION_CARD_DISCLOSURE
  )
  const toggle = useRef<HTMLButtonElement>(null)
  const wording = useAutomationRunWording(automation)
  const memberReason = useChatMemberReason()
  // A Member never gets its address.
  const hookId = memberReason ? null : automationHookId(automation)
  const botName = useBotForChat(owner)?.name ?? webhookUnknownBotName()
  const when = botAutomationWhen(automation)
  const ownAgentLabel = recomputeOn([revision, statuses], () =>
    ownAgent(saved, executionHostId, statuses)
  )
  const facts = [
    when,
    ownAgentLabel,
    results(saved),
    ...(automation.enabled ? [] : [t('components.native-chat.automationSaved.paused', 'paused')])
  ].filter(Boolean)
  const label = wording.say(saved.change === 'updated' ? 'updatedAutomation' : 'createdAutomation')
  const status = automation.enabled ? when : wording.say('paused')
  if (hookId && owner) {
    // Its URL is what the user needs next, so a webhook automation is a card, not a folded row.
    return (
      <NativeChatWebhookSetupCard
        target={owner.target}
        hookId={hookId}
        botName={botName}
        name={automation.name}
      />
    )
  }
  return (
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
          toggle.current?.focus()
        }
      }}
    >
      <NativeChatAutomationRowFrame
        mark={automationRowMark(automation)}
        lead={label}
        name={automation.name}
        status={status}
        timestamp={timestamp}
        open={open}
        onToggle={() => setOpen(!open)}
        toggleRef={toggle}
        // Live settings and controls, never cut.
        clampDetails={false}
      >
        <>
          <p className={ROW_NOTE}>{facts.join(' · ')}</p>
          {open ? (
            <NativeChatAutomationCardDetails
              automationId={automation.id}
              environmentId={
                owner?.target.kind === 'environment' ? owner.target.environmentId : null
              }
              onEditInChat={owner ? () => draftChangeInChat(owner, automation.name) : null}
            />
          ) : null}
          <div className="mt-2">
            <button
              type="button"
              className={RUN_LINK_BUTTON}
              onClick={() =>
                openBotAutomation(
                  getRuntimeTargetHostId(owner?.target ?? { kind: 'local' }),
                  automation.id,
                  null
                )
              }
            >
              {wording.say('openAutomation')}
            </button>
          </div>
        </>
      </NativeChatAutomationRowFrame>
    </div>
  )
}
