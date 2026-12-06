import { ICON_STROKE } from '../../ui/icon'
import { isValidElement, type ReactNode } from 'react'
import {
  CalendarClock,
  CircleDot,
  ExternalLink,
  GitMerge,
  SquareTerminal,
  StickyNote
} from 'lucide-react-native'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { ListRow, ListRowSeparatorContext } from '../../ui/components/ListRow'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { prStateColor } from '../../worktree/row-presentation/WorktreeMetaGlyphs'
import { PrStateIcon } from '../../source-control/review/status/PrStateIcon'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'
import {
  buildWorkspaceDetailLinks,
  buildWorkspaceOrigin,
  workspaceNotes,
  type WorkspaceDetailLink,
  type WorkspaceOrigin
} from './workspace-details-model'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { WorkspaceAttachmentLabelFormats } from '../../../../src/shared/workspace-attachments/workspace-attachments'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

const ICON_SIZE = 20

const PROVIDER_LABELS: Record<WorkspaceDetailLink['provider'], string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  linear: 'Linear',
  jira: 'Jira',
  bitbucket: 'Bitbucket',
  'azure-devops': 'Azure DevOps',
  gitea: 'Gitea'
}
function stateLabels(t: Translate): Record<string, string> {
  return {
    open: t('hostScreen.workspaceDetailsSheet.prOpen', 'Open'),
    merged: t('hostScreen.workspaceDetailsSheet.merged', 'Merged'),
    closed: t('hostScreen.workspaceDetailsSheet.closed', 'Closed'),
    draft: t('hostScreen.workspaceDetailsSheet.draft', 'Draft')
  }
}
function attachmentLabelFormats(t: Translate): WorkspaceAttachmentLabelFormats {
  return {
    pr: (number) =>
      t('components.smartWorkspaceSourceRow.pullRequest', 'PR #{{number}}', { number }),
    mr: (number) =>
      t('components.smartWorkspaceSourceRow.mergeRequest', 'MR !{{number}}', { number }),
    issue: (number) =>
      t('components.smartWorkspaceSourceRow.issue', 'Issue #{{number}}', { number })
  }
}
function checkLabels(t: Translate): Record<string, string> {
  return {
    success: t('hostScreen.workspaceDetailsSheet.checksPassing', 'Checks: Passing'),
    failure: t('hostScreen.workspaceDetailsSheet.checksFailing', 'Checks: Failing'),
    pending: t('hostScreen.workspaceDetailsSheet.checksPending', 'Checks: Pending'),
    cancelled: t('pullRequest.checkStatus.cancelled', 'Cancelled')
  }
}

export function WorkspaceDetailsSheet(props: { row: Worktree; onOpenLink: (url: string) => void }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { row, onOpenLink } = props
  const origin = buildWorkspaceOrigin(row)
  const OriginIcon = origin?.kind === 'automation' ? CalendarClock : SquareTerminal
  const notes = workspaceNotes(row)
  const rows: ReactNode[] = buildWorkspaceDetailLinks(row, attachmentLabelFormats(t)).map(
    (item) => <LinkRow key={item.key} item={item} onOpen={onOpenLink} />
  )
  if (origin) {
    rows.push(
      <ListRow
        key="origin"
        testID="workspace-origin"
        title={originLabel(origin, t)}
        leading={{ kind: 'icon', icon: OriginIcon }}
      />
    )
  }
  if (notes) {
    rows.push(
      // Notes wrap and stay selectable, which a ListRow title cannot; laid out on the same grid.
      <View key="notes" className="flex-row items-start gap-3 px-4 py-3">
        <StickyNote strokeWidth={ICON_STROKE} size={ICON_SIZE} color={colors.mutedForeground} />
        <Text variant="subhead" tone="muted" selectable className="flex-1">
          {notes}
        </Text>
      </View>
    )
  }
  return rows.length > 0 ? (
    <View testID="workspace-details">
      <View className="mb-3 overflow-hidden rounded-lg bg-card">
        {rows.filter(isValidElement).map((row, index) => (
          <ListRowSeparatorContext key={String(row.key)} value={index < rows.length - 1}>
            {row}
          </ListRowSeparatorContext>
        ))}
      </View>
    </View>
  ) : null
}

function originLabel(origin: WorkspaceOrigin, t: Translate): string {
  if (origin.kind === 'cli') {
    return t('hostScreen.workspaceDetailsSheet.createdFromCli', 'Created from Orca CLI')
  }
  return origin.name
    ? t(
        'hostScreen.workspaceDetailsSheet.createdByNamedAutomation',
        'Created by automation \u201c{{name}}\u201d',
        {
          name: origin.name
        }
      )
    : t('hostScreen.workspaceDetailsSheet.createdByAutomation', 'Created by automation')
}

function ReviewIcon({ item }: { item: WorkspaceDetailLink }) {
  // PR state colours are the review screens' domain palette.
  const domainColors = useMobileColors()
  const state = item.state ?? ''
  const color = prStateColor(state, domainColors)
  // GitLab draws every open MR with the merge glyph.
  if (item.type === 'mr' && state !== 'closed' && state !== 'draft') {
    return <GitMerge strokeWidth={ICON_STROKE} size={ICON_SIZE} color={color} />
  }
  return <PrStateIcon state={state} size={ICON_SIZE} color={color} />
}

function LinkIcon({ item }: { item: WorkspaceDetailLink }) {
  const colors = useUiColors()
  if (item.type !== 'issue') {
    return <ReviewIcon item={item} />
  }
  if (item.provider === 'linear' || item.provider === 'jira') {
    return (
      <TaskProviderLogo provider={item.provider} size={ICON_SIZE} color={colors.mutedForeground} />
    )
  }
  return <CircleDot strokeWidth={ICON_STROKE} size={ICON_SIZE} color={colors.mutedForeground} />
}

function linkMeta(item: WorkspaceDetailLink, t: Translate): string {
  const reference = item.title ? item.label : null
  if (item.type === 'issue') {
    return [reference, PROVIDER_LABELS[item.provider]].filter(Boolean).join(' · ')
  }
  // As the desktop's tone rule: checks only speak for a review that is still open.
  const checks = item.state === 'open' && item.checks ? checkLabels(t)[item.checks] : null
  return [reference, item.state ? stateLabels(t)[item.state] : null, checks]
    .filter(Boolean)
    .join(' · ')
}

function LinkRow({ item, onOpen }: { item: WorkspaceDetailLink; onOpen: (url: string) => void }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const url = item.url
  const meta = linkMeta(item, t)
  return (
    <ListRow
      title={item.title ?? item.label}
      subtitle={meta || undefined}
      leading={{ kind: 'custom', node: <LinkIcon item={item} />, width: 24 }}
      trailing={
        url ? (
          <ExternalLink strokeWidth={ICON_STROKE} size={16} color={colors.mutedForeground} />
        ) : undefined
      }
      onPress={url ? () => onOpen(url) : undefined}
      role={url ? 'link' : undefined}
      accessibilityLabel={
        !url
          ? undefined
          : item.title
            ? t('hostScreen.workspaceDetailsSheet.openLinkWithTitle', 'Open {{label}}, {{title}}', {
                label: item.label,
                title: item.title
              })
            : t('hostScreen.workspaceDetailsSheet.openLink', 'Open {{label}}', {
                label: item.label
              })
      }
    />
  )
}
