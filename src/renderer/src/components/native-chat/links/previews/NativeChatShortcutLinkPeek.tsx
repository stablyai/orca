import { ShortcutIcon } from '@/components/icons/ShortcutIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  refreshShortcutConnection,
  useShortcutConnected,
  useShortcutConnectionReadFailed
} from '@/lib/shortcut/shortcut-connection-store'
import { useAppStore } from '@/store/index'
import { INTEGRATION_SETTING_TARGET_IDS } from '@/components/settings/integrations/integrations-search'
import {
  formatShortcutStoryId,
  type ShortcutStoryReference
} from '../../../../../../shared/shortcut/shortcut-story-reference'
import { loadShortcutPreview, readCachedShortcutPreview } from './native-chat-shortcut-link-preview'
import { ShortcutStoryCard } from './ShortcutStoryCard'
import { useNativeChatHoverPreview } from './use-native-chat-hover-preview'

const PROVIDER_NAME = 'Shortcut'

function Header({ reference }: { reference: ShortcutStoryReference }): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <ShortcutIcon className="size-3.5 shrink-0" />
      <span className="shrink-0">{PROVIDER_NAME}</span>
      <span className="shrink-0 font-mono">{formatShortcutStoryId(reference.storyId)}</span>
    </div>
  )
}

function Skeleton(): React.JSX.Element {
  return (
    <div aria-hidden className="flex flex-col gap-1.5 motion-safe:animate-pulse">
      <div className="h-3.5 w-11/12 rounded bg-muted" />
      <div className="h-3.5 w-1/2 rounded bg-muted" />
      <div className="mt-0.5 h-3 w-1/3 rounded bg-muted" />
    </div>
  )
}

/** A Shortcut story's card: its status and context, read with the token saved in Settings. */
export function NativeChatShortcutPeekBody({
  reference
}: {
  reference: ShortcutStoryReference
}): React.JSX.Element {
  const connected = useShortcutConnected()
  const readFailed = useShortcutConnectionReadFailed()
  if (connected === null && readFailed) {
    return <ConnectionReadFailedNote reference={reference} />
  }
  // Remounts when connection flips so a card opened before connecting asks again.
  return connected === false ? (
    <ConnectShortcutNote reference={reference} />
  ) : (
    <ShortcutPeekContent key={String(connected)} reference={reference} />
  )
}

function ConnectionReadFailedNote({
  reference
}: {
  reference: ShortcutStoryReference
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-1.5">
      <Header reference={reference} />
      <div className="text-xs text-muted-foreground">
        {t('components.native-chat.shortcutPeek.unavailable', 'Preview unavailable.')}
      </div>
      <Button
        variant="link"
        size="inline"
        className="self-start"
        onClick={refreshShortcutConnection}
      >
        {t('components.native-chat.githubPeek.retry', 'Retry')}
      </Button>
    </div>
  )
}

function ConnectShortcutNote({
  reference
}: {
  reference: ShortcutStoryReference
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-1.5">
      <Header reference={reference} />
      <div className="text-xs text-muted-foreground">
        {t(
          'components.native-chat.shortcutPeek.connectPrompt',
          'Connect Shortcut in Settings to see this story here.'
        )}
      </div>
      <Button
        variant="link"
        size="inline"
        className="self-start"
        onClick={() => {
          const state = useAppStore.getState()
          state.openSettingsTarget({
            pane: 'integrations',
            repoId: null,
            sectionId: INTEGRATION_SETTING_TARGET_IDS.shortcut
          })
          state.openSettingsPage()
        }}
      >
        {t('components.native-chat.shortcutPeek.connect', 'Connect Shortcut')}
      </Button>
    </div>
  )
}

function ShortcutPeekContent({
  reference
}: {
  reference: ShortcutStoryReference
}): React.JSX.Element {
  const t = useTranslate()
  const { state, retry } = useNativeChatHoverPreview(
    `${reference.workspaceSlug ?? '*'}:${reference.storyId}`,
    () => readCachedShortcutPreview(reference),
    () => loadShortcutPreview(reference)
  )
  const result = state.status === 'ready' ? state.value : null
  if (result?.kind === 'story') {
    return <ShortcutStoryCard story={result.story} />
  }
  if (state.status === 'loading') {
    return (
      <div className="flex flex-col gap-1.5">
        <Header reference={reference} />
        <Skeleton />
      </div>
    )
  }
  const message =
    result?.kind === 'not-found'
      ? t('components.native-chat.shortcutPeek.notFound', 'This story was not found.')
      : result?.kind === 'other-workspace'
        ? t(
            'components.native-chat.shortcutPeek.otherWorkspace',
            'This story is in a different Shortcut workspace than the saved token.'
          )
        : result?.kind === 'auth-failed'
          ? t(
              'components.native-chat.shortcutPeek.authFailed',
              'Shortcut rejected the saved token. Update it in Settings.'
            )
          : t('components.native-chat.shortcutPeek.unavailable', 'Preview unavailable.')
  const retryable = !result || result.kind === 'failed'
  return (
    <div className="flex flex-col gap-1.5">
      <Header reference={reference} />
      <div className="text-xs text-muted-foreground">{message}</div>
      {retryable ? (
        <Button variant="link" size="inline" className="self-start" onClick={retry}>
          {t('components.native-chat.githubPeek.retry', 'Retry')}
        </Button>
      ) : null}
    </div>
  )
}
