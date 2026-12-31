import { SkillFilePreviewPanel } from './SkillFilePreviewPanel'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { ArrowLeft, FolderOpen, Share2, Trash2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'
import { sourceKindLabel } from '../presentation/skill-display-labels'
import { skillAgentLabel } from './skill-agent-filter'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

const UPDATED_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric'
}

function DetailRow({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  )
}

/** Root provenance identifies every consuming agent, unlike the coarse provider tag. */
function agentNames(
  skill: DiscoveredSkill,
  agentByRootPath: ReadonlyMap<string, string>
): string[] {
  const roots = skill.rootPaths?.length ? skill.rootPaths : [skill.rootPath]
  const labels = roots
    .map((root) => agentByRootPath.get(root))
    .filter((agent): agent is string => Boolean(agent))
    .map(skillAgentLabel)
  return [...new Set(labels)].sort((left, right) => left.localeCompare(right))
}

export function SkillDetailDialog({
  skill,
  agentByRootPath,
  sourceLabels,
  shareable,
  deletable,
  deleteDisabledReason,
  onOpenChange,
  onShare,
  onDelete,
  onReveal,
  runtimeTarget,
  ownerHostId
}: {
  skill: DiscoveredSkill | null
  agentByRootPath: ReadonlyMap<string, string>
  /** English source label → UI-language label. */
  sourceLabels: ReadonlyMap<string, string>
  shareable: boolean
  deletable: boolean
  /** Remote deletion is supported, so disabled actions need a specific cause. */
  deleteDisabledReason: string | null
  onOpenChange: (open: boolean) => void
  onShare: () => void
  onDelete: () => void
  onReveal: () => void
  runtimeTarget: RuntimeClientTarget | null
  /** Host the skill file lives on. */
  ownerHostId: ExecutionHostId
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (!skill) {
    return null
  }

  const agents = agentNames(skill, agentByRootPath)
  const previewTarget = skill.installed ? runtimeTarget : null

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        size="flush"
        scrollable
        className={
          previewTarget
            ? 'h-[min(52rem,calc(100dvh-3rem))] w-[calc(100vw-2rem)] grid-rows-[auto_auto_minmax(5rem,1fr)_auto] sm:max-w-6xl'
            : 'max-w-2xl grid-rows-[auto_minmax(5rem,1fr)_auto]'
        }
      >
        {/* Why: pr-10 keeps the title clear of the dialog's own close button. */}
        <DialogHeader className="space-y-1 border-b border-border py-4 pr-10 pl-5">
          <div className="flex min-w-0 items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              <ArrowLeft className="size-4" />
              {t('auto.components.skills.SkillsList.listLabel', 'Skills')}
            </Button>
            <DialogTitle className="min-w-0">
              <span className="block truncate" title={skill.name}>
                {skill.name}
              </span>
            </DialogTitle>
            {!skill.installed ? (
              <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">
                {t('auto.components.skills.SkillsPage.35b9a724a0', 'Available')}
              </Badge>
            ) : null}
          </div>
          <DialogDescription className="text-xs">
            {sourceKindLabel(skill.sourceKind, t)}
            {' · '}
            {sourceLabels.get(skill.sourceLabel) ?? skill.sourceLabel}
          </DialogDescription>
        </DialogHeader>

        <div
          className={
            previewTarget
              ? 'scrollbar-sleek relative max-h-[22dvh] min-h-0 space-y-2 overflow-y-auto px-5 py-3'
              : 'scrollbar-sleek relative max-h-[60vh] min-h-0 space-y-4 overflow-y-auto px-5 py-4'
          }
        >
          <p className="whitespace-pre-wrap break-words text-sm leading-6">
            {skill.description ??
              t('auto.components.skills.SkillsPage.9963dff6d3', 'No description found.')}
          </p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
            {agents.length > 0 ? (
              <DetailRow label={t('auto.components.skills.SkillDetailDialog.agents', 'Agents')}>
                {agents.join(', ')}
              </DetailRow>
            ) : null}
            <DetailRow label={t('auto.components.skills.SkillDetailDialog.updated', 'Updated')}>
              {skill.updatedAt
                ? uiDateTimeFormat(UPDATED_OPTIONS, intlLocale).format(new Date(skill.updatedAt))
                : t('auto.components.skills.SkillRow.updatedUnknown', 'No date')}
            </DetailRow>
            <DetailRow label={t('auto.components.skills.SkillRow.detailPath', 'Path')}>
              {/* Use a labelled button so its tooltip cannot cover the path itself. */}
              <span className="flex min-w-0 items-start gap-2">
                <span className="min-w-0 flex-1 break-all font-mono">{skill.skillFilePath}</span>
                <CopyTextButton
                  showLabel
                  text={formatClipboardFilePath(skill.skillFilePath, ownerHostId)}
                  writeText={copyPathText}
                  label={t('auto.components.skills.SkillDetailDialog.copy', 'Copy')}
                  variant="ghost-muted"
                  className="-my-1 shrink-0"
                />
              </span>
            </DetailRow>
          </dl>
        </div>
        {previewTarget ? (
          <SkillFilePreviewPanel
            key={JSON.stringify([ownerHostId, skill.id])}
            skillId={skill.id}
            target={previewTarget}
          />
        ) : null}

        <DialogFooter variant="bar" className="shrink-0 flex-row flex-wrap items-center">
          <Button type="button" variant="ghost" size="sm" onClick={onReveal}>
            <FolderOpen className="size-3.5" />
            {t('auto.components.skills.SkillsPage.dc4c3328ee', 'Reveal file')}
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="pointer-events-auto mr-auto inline-flex">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  disabled={!deletable}
                  onClick={onDelete}
                >
                  <Trash2 className="size-3.5" />
                  {t('auto.components.skills.SkillRow.deleteSkill', 'Delete…')}
                </Button>
              </span>
            </TooltipTrigger>
            {deleteDisabledReason && !deletable ? (
              <TooltipContent side="top" sideOffset={4}>
                {deleteDisabledReason}
              </TooltipContent>
            ) : null}
          </Tooltip>
          <Button type="button" size="sm" disabled={!shareable} onClick={onShare}>
            <Share2 className="size-3.5" />
            {t('auto.components.skills.SkillCard.d25a1b8ae6', 'Share skill')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
