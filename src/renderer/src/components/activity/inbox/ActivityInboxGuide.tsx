import React from 'react'
import { CircleHelp, X } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { OrcaLogoSettingsIcon } from '@/components/settings/page/orca-logo-settings-icon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

// Pasted into an agent's instructions, so it stays English whatever language Orca shows.
const AGENT_INSTRUCTIONS = `If you have the orca-cli skill, use it to leave me notes and questions in Orca's Activity, apart from your chat replies: a note when a task is finished or something unexpected changes it, a question when a decision of mine can wait while you work on. Remove a question once I have answered it. The skill names the command to run here, and its guide (\`skills get orca-cli\`, "Tell your user something") has the exact commands and how often to send.`

export function ActivityInboxGuide({
  shown,
  onClose
}: {
  shown: boolean
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!shown) {
    return null
  }
  const close = t('activityInbox.guide.close', 'Close')
  return (
    <section
      aria-label={t('activityInbox.guide.open', 'About messages')}
      className="relative mb-1.5 flex shrink-0 flex-col gap-1.5 rounded-xl bg-foreground/[0.035] px-3 py-2.5 inset-ring inset-ring-border dark:bg-muted"
    >
      <span className="flex h-5 items-center gap-1.5 pr-6 text-2xs leading-4 text-muted-foreground">
        <OrcaLogoSettingsIcon className="size-4 shrink-0" />
        <span className="font-medium text-foreground/80">
          {t('activityInbox.guide.from', 'Orca')}
        </span>
      </span>
      <span className="text-[13px] font-medium leading-5 text-foreground">
        {t('activityInbox.guide.title', 'Agents can leave you messages here')}
      </span>
      <div className="flex flex-col gap-1.5 text-xs leading-4 text-muted-foreground">
        <p>
          {t(
            'activityInbox.guide.what',
            'You get a note when a task is finished, and a question when a decision is yours. An agent that stops for your answer or permission shows here too. Open a message to go to its agent.'
          )}
        </p>
        <p>
          {t(
            'activityInbox.guide.how',
            "Agents need Orca's skills for this. To have them do it every time, add this text to their instructions, such as CLAUDE.md or AGENTS.md:"
          )}
        </p>
      </div>
      <pre
        tabIndex={0}
        className="max-h-32 overflow-y-auto rounded-md border border-border bg-background/60 px-2 py-1.5 font-mono text-2xs leading-4 whitespace-pre-wrap text-foreground/80 outline-none [overflow-wrap:anywhere] scrollbar-sleek focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {AGENT_INSTRUCTIONS}
      </pre>
      <div className="flex flex-wrap items-center gap-1.5">
        <CopyTextButton
          text={AGENT_INSTRUCTIONS}
          label={t('activityInbox.guide.copy', 'Copy instructions for agents')}
          showLabel
          variant="outline"
        />
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() =>
            appStoreActions.openModal('setup-guide', { setupStepId: 'agent-capabilities' })
          }
        >
          {t('activityInbox.guide.skills', "Set up Orca's skills")}
        </Button>
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={close}
            className="absolute top-2.5 right-2 size-5"
            onClick={onClose}
          >
            <X className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {close}
        </TooltipContent>
      </Tooltip>
    </section>
  )
}

export function ActivityInboxGuideButton({
  available,
  onClick
}: {
  available: boolean
  onClick: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!available) {
    return null
  }
  const about = t('activityInbox.guide.open', 'About messages')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={about}
          onClick={onClick}
        >
          <CircleHelp className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {about}
      </TooltipContent>
    </Tooltip>
  )
}
