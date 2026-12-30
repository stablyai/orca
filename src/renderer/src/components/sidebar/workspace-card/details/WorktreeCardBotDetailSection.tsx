import React from 'react'
import { Cpu } from 'lucide-react'
import type { Bot } from '../../../../../../shared/bot-types'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from './WorktreeCardDetailSection'
import { DetailHeader } from '../metadata/WorktreeCardMetadataControls'
import { useTranslate } from '@/i18n/use-translate'
import type { CliWorkspaceProvenance } from '../../../../../../shared/worktree/types'
import type { WorktreeCardActiveWorkerDisplay } from '../metadata/worktree-card-meta-types'
import { WorktreeCardCliDetailSection } from './WorktreeCardCliDetailSection'

export function WorktreeCardBotDetailSection({
  bot
}: {
  bot: Pick<Bot, 'id' | 'name' | 'avatar' | 'hostId'>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <WorktreeCardDetailSection>
      <DetailHeader
        icon={<BotAvatar bot={bot} className="size-3 rounded-sm border-0 text-[8px]" />}
        label={t('bots.workspaces.botHeader', 'Bot')}
      />
      <WorktreeCardDetailSectionContent>
        <div className="text-[13px] font-semibold leading-snug text-foreground break-words">
          {t('bots.workspaces.madeBy', 'Made by {{name}}', { name: bot.name })}
        </div>
      </WorktreeCardDetailSectionContent>
    </WorktreeCardDetailSection>
  )
}

function WorktreeCardActiveWorkerDetailSection({
  activeWorker
}: {
  activeWorker: WorktreeCardActiveWorkerDisplay | true
}): React.JSX.Element {
  const t = useTranslate()
  const count = typeof activeWorker === 'object' ? activeWorker.count : 1
  const detail =
    typeof activeWorker === 'object'
      ? activeWorker.taskTitle || activeWorker.displayName
      : undefined
  const heading =
    detail ||
    (count > 1
      ? t('sidebar.worktreeCard.activeWorkersCount', '{{count}} active workers', { count })
      : t('sidebar.worktreeCard.activeWorker', 'Active worker'))
  return (
    <WorktreeCardDetailSection>
      <DetailHeader
        icon={<Cpu className="size-3 text-agent-working-text" />}
        label={t('sidebar.worktreeCard.activeWorker', 'Active worker')}
      />
      <WorktreeCardDetailSectionContent>
        <div className="text-[13px] font-semibold leading-snug text-foreground break-words">
          {heading}
        </div>
        {detail && count > 1 ? (
          <div className="text-2xs text-muted-foreground">
            {t('sidebar.worktreeCard.activeWorkersMore', '+{{count}} more active', {
              count: count - 1
            })}
          </div>
        ) : null}
      </WorktreeCardDetailSectionContent>
    </WorktreeCardDetailSection>
  )
}

/** Active worker and who made the workspace: its bot, then the CLI that created it. */
export function WorktreeCardOriginDetailSections({
  bot,
  cliProvenance,
  activeWorker
}: {
  bot?: Pick<Bot, 'id' | 'name' | 'avatar' | 'hostId'> | null
  cliProvenance?: CliWorkspaceProvenance | null
  activeWorker?: WorktreeCardActiveWorkerDisplay | boolean | null
}): React.JSX.Element {
  return (
    <>
      {activeWorker ? <WorktreeCardActiveWorkerDetailSection activeWorker={activeWorker} /> : null}
      {bot && <WorktreeCardBotDetailSection bot={bot} />}
      {cliProvenance && <WorktreeCardCliDetailSection provenance={cliProvenance} />}
    </>
  )
}
