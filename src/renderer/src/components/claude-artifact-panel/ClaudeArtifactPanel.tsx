import { useState } from 'react'
import { toast } from 'sonner'
import { AlertCircle, ArrowLeft, Copy, ExternalLink, Loader2, RotateCw, X } from 'lucide-react'
import type { ClaudeArtifactView } from '../../../../shared/artifacts/claude-artifacts'
import { CLAUDE_AI_SESSION_PARTITION } from '../../../../shared/artifacts/claude-artifacts'
import type { NativeChatClaudeArtifactKind } from '../../../../shared/native-chat/tools/native-chat-claude-artifacts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  buildHttpLinkActions,
  httpLinkActionDestinationsFor,
  openRoutedHttpLink,
  type HttpLinkDestination
} from '@/lib/browser/navigation/http-link-destinations'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ClaudeArtifactPanelOrigin } from '@/store/slices/ui/claude-artifact-panel-slice'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useClaudeArtifactRecord, useClaudeArtifactView } from './use-claude-artifact-reads'
import {
  CLAUDE_ARTIFACT_KIND_ICON,
  claudeArtifactFallbackTitle,
  claudeArtifactKindLabel,
  claudeArtifactRecordKind
} from './claude-artifact-presentation'
import { ClaudeArtifactVersionPicker } from './ClaudeArtifactVersionPicker'
import { ClaudeArtifactCopyFrame } from './ClaudeArtifactCopyFrame'
import { ClaudeArtifactViewerFrame } from './ClaudeArtifactViewerFrame'
import {
  claudeArtifactLinkOwner,
  type ClaudeArtifactLinkSource
} from './claude-artifact-link-owner'

export type ClaudeArtifactPanelLayout = 'side' | 'full'

function openArtifactLink(
  url: string,
  source: ClaudeArtifactLinkSource,
  destination: HttpLinkDestination | undefined
): void {
  const { worktreeId } = source
  if (worktreeId) {
    openRoutedHttpLink(url, {
      worktreeId,
      sourceOwner: { kind: 'local' },
      ...(destination ? { forceDestination: destination } : {})
    })
    return
  }
  openOwnedHttpLink(url, {
    sourceOwner: claudeArtifactLinkOwner(useAppStore.getState(), source),
    ...(destination === 'system' ? { forceSystemBrowser: true } : {}),
    ...(destination === 'topo' ? { forceInApp: true } : {})
  })
}

/** Topo's browser or the system's, as chat links offer them; claude.ai keeps its session there. */
function BrowserActions({ url, source }: { url: string; source: ClaudeArtifactLinkSource }) {
  const t = useTranslate()
  const openLinksInApp = useAppStoreKey('settings', (settings) => settings?.openLinksInApp)
  const destinations = httpLinkActionDestinationsFor({ openLinksInApp }, { kind: 'local' }, false)
  const { primary, alternate } = buildHttpLinkActions(
    destinations,
    (destination) => openArtifactLink(url, source, destination),
    undefined,
    t
  )
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Button type="button" size="sm" variant="secondary" onClick={() => void primary.run()}>
        <ExternalLink aria-hidden />
        {primary.label}
      </Button>
      {alternate ? (
        <Button type="button" size="sm" variant="ghost" onClick={() => void alternate.run()}>
          {alternate.label}
        </Button>
      ) : null}
    </div>
  )
}

function unavailableText(view: Extract<ClaudeArtifactView, { mode: 'unavailable' }>, t: Translate) {
  switch (view.reason) {
    case 'pending':
      return t(
        'auto.components.claudeArtifacts.panel.pending',
        'Topo is still copying this version.'
      )
    case 'too-large':
      return t(
        'auto.components.claudeArtifacts.panel.tooLarge',
        'This version is too large for Topo to keep a copy.'
      )
    case 'source-gone':
    case 'store-unavailable':
    case 'upload-failed':
      return t('auto.components.claudeArtifacts.panel.noCopy', 'Topo has no copy of this version.')
  }
}

function Notice({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <AlertCircle aria-hidden className="size-6 text-muted-foreground" />
      <p className="max-w-sm text-sm font-medium text-foreground">{title}</p>
      {children}
    </div>
  )
}

/** A copy's signed URL is renewed in the background; the frame keeps the one it loaded so the
 *  page the reader is using never reloads under them. A reload or another version takes the newest. */
function StableCopyFrame({
  view,
  title,
  reloadSignal
}: {
  view: Extract<ClaudeArtifactView, { mode: 'topo-copy' }>
  title: string
  reloadSignal: number
}) {
  const [held, setHeld] = useState({
    versionId: view.versionId,
    reloadSignal,
    src: view.contentUrl
  })
  if (held.versionId !== view.versionId || held.reloadSignal !== reloadSignal) {
    setHeld({ versionId: view.versionId, reloadSignal, src: view.contentUrl })
  }
  return (
    <ClaudeArtifactCopyFrame key={`${held.src}:${reloadSignal}`} src={held.src} title={title} />
  )
}

function PanelBody({
  view,
  fallbackUrl,
  kind,
  title,
  linkSource,
  reloadSignal
}: {
  view: ReturnType<typeof useClaudeArtifactView>['read']
  fallbackUrl: string | null
  kind: NativeChatClaudeArtifactKind
  title: string
  linkSource: ClaudeArtifactLinkSource
  reloadSignal: number
}) {
  const t = useTranslate()
  const [viaClaude, setViaClaude] = useState(false)
  const desktop = !isWebClientLocation()
  if (view.status === 'loading') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }
  // A host without the record still knows nothing a claude.ai link can't show.
  const shown: ClaudeArtifactView | null =
    view.status === 'ready'
      ? view.value
      : fallbackUrl
        ? {
            mode: 'claude-viewer',
            versionId: null,
            url: fallbackUrl,
            partition: CLAUDE_AI_SESSION_PARTITION
          }
        : null
  if (!shown) {
    return (
      <Notice
        title={t(
          'auto.components.claudeArtifacts.panel.notFound',
          'This host has no record of this artifact.'
        )}
      />
    )
  }
  const viewer = (url: string) =>
    desktop ? (
      <ClaudeArtifactViewerFrame
        key={`${url}:${reloadSignal}`}
        url={url}
        kind={kind}
        onFailedAction={<BrowserActions url={url} source={linkSource} />}
      />
    ) : (
      <Notice
        title={t(
          'auto.components.claudeArtifacts.panel.openOutside',
          'Only claude.ai can draw this artifact. Open it in a browser signed in to claude.ai.'
        )}
      >
        <BrowserActions url={url} source={linkSource} />
      </Notice>
    )
  if (shown.mode === 'topo-copy') {
    return <StableCopyFrame view={shown} title={title} reloadSignal={reloadSignal} />
  }
  if (shown.mode === 'claude-viewer' || viaClaude) {
    return viewer(shown.url)
  }
  return (
    <Notice title={unavailableText(shown, t)}>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {desktop ? (
          <Button type="button" size="sm" onClick={() => setViaClaude(true)}>
            {t('auto.components.claudeArtifacts.panel.viewWithClaude', 'View with claude.ai')}
          </Button>
        ) : null}
        <BrowserActions url={shown.url} source={linkSource} />
      </div>
    </Notice>
  )
}

function HeaderIconButton({
  label,
  onClick,
  children
}: {
  label: string
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** One Claude artifact, usable: a copied page in an isolated frame, or claude.ai itself. */
export function ClaudeArtifactPanel({
  recordId,
  versionId,
  origin,
  layout,
  onClose
}: {
  recordId: string
  /** Null follows the newest version. */
  versionId: string | null
  origin: ClaudeArtifactPanelOrigin | null
  layout: ClaudeArtifactPanelLayout
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const target = origin?.target ?? { kind: 'local' as const }
  const record = useClaudeArtifactRecord(target, recordId)
  const { read: view, reload } = useClaudeArtifactView(target, recordId, versionId)
  const [reloadSignal, setReloadSignal] = useState(0)
  const updated = useAppStoreKey(
    'claudeArtifactPanel',
    (claudeArtifactPanel) => claudeArtifactPanel.updatedRecordIds[recordId] !== undefined
  )
  const held = record.status === 'ready' ? record.value : null
  const hint = origin?.artifact
  const kind = hint?.kind ?? (held ? claudeArtifactRecordKind(held) : 'artifact')
  const title = hint?.title ?? held?.title ?? claudeArtifactFallbackTitle(t)
  const artifactUrl = held?.artifactUrl ?? hint?.artifactUrl ?? null
  const worktreeId = origin?.worktreeId ?? held?.origin.worktreeId ?? null
  const linkSource: ClaudeArtifactLinkSource = { target, worktreeId }
  const Icon = CLAUDE_ARTIFACT_KIND_ICON[kind]
  const copyLink = (): void => {
    if (!artifactUrl) {
      return
    }
    void window.api.ui.writeClipboardText(artifactUrl).then(
      () => toast.success(t('auto.components.claudeArtifacts.card.copied', 'Link copied')),
      () =>
        toast.error(t('auto.components.claudeArtifacts.card.copyFailed', 'Could not copy the link'))
    )
  }
  return (
    <section
      aria-label={title}
      data-claude-artifact-panel={layout}
      className="@container/panel flex size-full min-h-0 min-w-0 flex-col bg-background text-foreground"
    >
      <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border px-2">
        {layout === 'full' ? (
          <Button type="button" size="sm" variant="ghost" className="shrink-0" onClick={onClose}>
            <ArrowLeft aria-hidden />
            {t('auto.components.claudeArtifacts.panel.backToChat', 'Back to chat')}
          </Button>
        ) : (
          <Icon aria-hidden className="ml-1 size-4 shrink-0 text-muted-foreground" />
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium">{title}</span>
          <span className="hidden shrink-0 text-xs text-muted-foreground @lg/panel:inline">
            {claudeArtifactKindLabel(kind, t)}
          </span>
          {held ? (
            <ClaudeArtifactVersionPicker
              versions={held.versions}
              versionId={versionId}
              onSelect={(next) => useAppStore.getState().selectClaudeArtifactVersion(next)}
            />
          ) : null}
          {updated ? (
            <Badge variant="tag" className="shrink-0">
              {t('auto.components.claudeArtifacts.card.updated', 'Updated')}
            </Badge>
          ) : null}
        </div>
        <HeaderIconButton
          label={t('auto.components.claudeArtifacts.panel.reload', 'Reload')}
          onClick={() => {
            reload()
            setReloadSignal((value) => value + 1)
          }}
        >
          <RotateCw aria-hidden />
        </HeaderIconButton>
        {artifactUrl ? (
          <>
            <HeaderIconButton
              label={t('auto.components.claudeArtifacts.card.openInBrowser', 'Open in browser')}
              onClick={() => openArtifactLink(artifactUrl, linkSource, undefined)}
            >
              <ExternalLink aria-hidden />
            </HeaderIconButton>
            <HeaderIconButton
              label={t('auto.components.claudeArtifacts.card.copyLink', 'Copy link')}
              onClick={copyLink}
            >
              <Copy aria-hidden />
            </HeaderIconButton>
          </>
        ) : null}
        {layout === 'side' ? (
          <HeaderIconButton
            label={t('auto.components.claudeArtifacts.panel.close', 'Close artifact')}
            onClick={onClose}
          >
            <X aria-hidden />
          </HeaderIconButton>
        ) : null}
      </header>
      <PanelBody
        key={`${recordId}:${versionId ?? ''}`}
        view={view}
        fallbackUrl={hint?.artifactUrl ?? held?.artifactUrl ?? null}
        kind={kind}
        title={title}
        linkSource={linkSource}
        reloadSignal={reloadSignal}
      />
    </section>
  )
}
