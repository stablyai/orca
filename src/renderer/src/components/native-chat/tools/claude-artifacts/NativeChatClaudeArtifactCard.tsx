import { useContext } from 'react'
import { toast } from 'sonner'
import { Copy, ExternalLink, PanelRight, RefreshCw } from 'lucide-react'
import type {
  ClaudeArtifactRecord,
  ClaudeArtifactSnapshot
} from '../../../../../../shared/artifacts/claude-artifacts'
import type {
  NativeChatClaudeArtifact,
  NativeChatTurnClaudeArtifact
} from '../../../../../../shared/native-chat/tools/native-chat-claude-artifacts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  useClaudeArtifactRecord,
  useClaudeArtifactView
} from '../../../claude-artifact-panel/use-claude-artifact-reads'
import {
  CLAUDE_ARTIFACT_KIND_ICON,
  claudeArtifactFallbackTitle,
  claudeArtifactKindLabel,
  claudeArtifactVersionLabel
} from '../../../claude-artifact-panel/claude-artifact-presentation'
import { ClaudeArtifactCopyFrame } from '../../../claude-artifact-panel/ClaudeArtifactCopyFrame'
import { claudeArtifactLinkOwner } from '../../../claude-artifact-panel/claude-artifact-link-owner'
import { NativeChatMarkdownImageOwnerContext } from '../../media/images/native-chat-markdown-image-owner'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { useNativeChatClaudeArtifactHost } from './native-chat-claude-artifact-host'
import { useRegisterPastedClaudeArtifact } from './register-pasted-claude-artifact'

function snapshotNote(snapshot: ClaudeArtifactSnapshot | undefined, t: Translate): string | null {
  if (snapshot?.status === 'pending') {
    return t('auto.components.claudeArtifacts.card.copying', 'Copying…')
  }
  if (snapshot?.status === 'missing') {
    return snapshot.reason === 'too-large'
      ? t('auto.components.claudeArtifacts.card.tooLarge', 'Too large to keep a copy in Topo')
      : t('auto.components.claudeArtifacts.card.noCopy', 'No copy in Topo yet')
  }
  return null
}

function statusNote(
  artifact: NativeChatClaudeArtifact,
  record: ClaudeArtifactRecord | null,
  t: Translate
): string | null {
  if ((record?.renderMode ?? artifact.renderMode) === 'claude-viewer') {
    return t('auto.components.claudeArtifacts.card.viewer', 'Opens with your claude.ai session')
  }
  return snapshotNote(record?.versions[0]?.snapshot, t)
}

function useArtifactActions(artifact: NativeChatClaudeArtifact): {
  view: () => void
  openInBrowser: (event: React.MouseEvent<HTMLElement>) => void
  copyLink: () => void
} {
  const t = useTranslate()
  const host = useNativeChatClaudeArtifactHost()
  const onLinkClick = useNativeChatLinkClick()
  const { artifactKey, artifactUrl, title, kind, renderMode } = artifact
  return {
    view: () =>
      useAppStore.getState().openClaudeArtifactPanel(artifactKey, null, {
        ...host,
        artifact: { artifactUrl, title, kind, renderMode }
      }),
    openInBrowser: (event) => {
      // The chat's own link vocabulary: Topo or system browser, as the reader set it.
      if (onLinkClick) {
        onLinkClick(event, artifactUrl)
        return
      }
      openOwnedHttpLink(artifactUrl, {
        ...(host.worktreeId ? { worktreeId: host.worktreeId } : {}),
        sourceOwner: claudeArtifactLinkOwner(useAppStore.getState(), host)
      })
    },
    copyLink: () => {
      void window.api.ui.writeClipboardText(artifactUrl).then(
        () => toast.success(t('auto.components.claudeArtifacts.card.copied', 'Link copied')),
        () =>
          toast.error(
            t('auto.components.claudeArtifacts.card.copyFailed', 'Could not copy the link')
          )
      )
    }
  }
}

function Thumbnail({
  artifact,
  contentUrl,
  title,
  onOpen
}: {
  artifact: NativeChatClaudeArtifact
  contentUrl: string | null
  title: string
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = CLAUDE_ARTIFACT_KIND_ICON[artifact.kind]
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t('auto.components.claudeArtifacts.card.openPreview', 'View {{title}}', {
        title
      })}
      className="relative aspect-[16/10] w-full shrink-0 overflow-hidden rounded-md border border-chat-code-border bg-chat-code-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @md:w-48"
    >
      {contentUrl ? (
        <ClaudeArtifactCopyFrame src={contentUrl} title={title} thumbnail className="size-full" />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center text-chat-foreground-faint">
          <Icon aria-hidden className="size-8" strokeWidth={1.5} />
        </span>
      )}
    </button>
  )
}

function ArtifactCard({ artifact }: { artifact: NativeChatClaudeArtifact }): React.JSX.Element {
  const t = useTranslate()
  const host = useNativeChatClaudeArtifactHost()
  const chatVisible = useContext(NativeChatMarkdownImageOwnerContext)?.isVisible ?? true
  useRegisterPastedClaudeArtifact(artifact)
  const record = useClaudeArtifactRecord(host.target, artifact.artifactKey)
  const held = record.status === 'ready' ? record.value : null
  const renderMode = held?.renderMode ?? artifact.renderMode
  const { read: view } = useClaudeArtifactView(
    host.target,
    artifact.artifactKey,
    null,
    renderMode === 'topo-copy' && chatVisible
  )
  const contentUrl =
    view.status === 'ready' && view.value.mode === 'topo-copy' ? view.value.contentUrl : null
  const updated = useAppStoreKey(
    'claudeArtifactPanel',
    (claudeArtifactPanel) =>
      claudeArtifactPanel.updatedRecordIds[artifact.artifactKey] !== undefined
  )
  const viewing = useAppStoreKey(
    'claudeArtifactPanel',
    (claudeArtifactPanel) => claudeArtifactPanel.recordId === artifact.artifactKey
  )
  const actions = useArtifactActions(artifact)
  const title = artifact.title ?? held?.title ?? claudeArtifactFallbackTitle(t)
  const Icon = CLAUDE_ARTIFACT_KIND_ICON[artifact.kind]
  const version = claudeArtifactVersionLabel(
    artifact.latest.versionNumber ?? held?.versions[0]?.versionNumber ?? null,
    held ? held.versions.length : null,
    t
  )
  const note = statusNote(artifact, held, t)
  return (
    <div
      data-claude-artifact-card
      className={cn(
        '@container rounded-lg border border-chat-code-border p-2 text-sm',
        viewing && 'border-ring/60'
      )}
    >
      <div className="flex flex-col gap-3 @md:flex-row">
        <Thumbnail
          artifact={{ ...artifact, renderMode }}
          contentUrl={contentUrl}
          title={title}
          onOpen={actions.view}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1 py-0.5 @md:pr-1">
          <div className="flex min-w-0 items-center gap-1.5 text-2xs font-semibold tracking-wider text-chat-foreground-faint uppercase">
            <Icon aria-hidden className="size-3.5 shrink-0" />
            <span>{claudeArtifactKindLabel(artifact.kind, t)}</span>
            {version ? (
              <span className="font-normal tracking-normal normal-case">{version}</span>
            ) : null}
            {updated ? (
              <Badge variant="tag">
                {t('auto.components.claudeArtifacts.card.updated', 'Updated')}
              </Badge>
            ) : null}
          </div>
          <div className="line-clamp-2 font-medium break-words text-chat-foreground-strong">
            {title}
          </div>
          {note ? <div className="text-xs text-chat-foreground-faint">{note}</div> : null}
          <div className="mt-auto flex flex-wrap items-center gap-1 pt-1.5">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-pressed={viewing}
              onClick={actions.view}
            >
              <PanelRight aria-hidden />
              {t('auto.components.claudeArtifacts.card.view', 'View')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={actions.openInBrowser}>
              <ExternalLink aria-hidden />
              {t('auto.components.claudeArtifacts.card.openInBrowser', 'Open in browser')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={actions.copyLink}>
              <Copy aria-hidden />
              {t('auto.components.claudeArtifacts.card.copyLink', 'Copy link')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function UpdateLine({
  artifact,
  versionNumber
}: {
  artifact: NativeChatClaudeArtifact
  versionNumber: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const actions = useArtifactActions(artifact)
  const version = claudeArtifactVersionLabel(versionNumber, null, t)
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint">
      <RefreshCw aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {t('auto.components.claudeArtifacts.card.updatedLine', 'Updated {{title}}', {
          title: artifact.title ?? claudeArtifactFallbackTitle(t)
        })}
        {version ? ` · ${version}` : ''}
      </span>
      <Button type="button" size="xs" variant="ghost" onClick={actions.view}>
        {t('auto.components.claudeArtifacts.card.view', 'View')}
      </Button>
    </div>
  )
}

/** Claude artifacts a turn published: a card where each first appeared, a line where it changed. */
export function NativeChatClaudeArtifactCard({
  entries
}: {
  entries: readonly NativeChatTurnClaudeArtifact[]
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      {entries.map((entry) =>
        entry.role === 'card' ? (
          <ArtifactCard key={entry.artifact.artifactKey} artifact={entry.artifact} />
        ) : (
          <UpdateLine
            key={entry.artifact.artifactKey}
            artifact={entry.artifact}
            versionNumber={entry.version.versionNumber}
          />
        )
      )}
    </div>
  )
}
