import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useReadOnScreenAttention } from '../attention/useReadOnScreenAttention'
import { useOsc52ClipboardDefaultOnNotice } from '../components/terminal-pane/clipboard/osc52-clipboard-default-on-notice'
import { useWindowsTerminalFontWeightNotice } from '../components/terminal-pane/appearance/windows-terminal-font-weight-notice'
import { useTerminalAttentionDeprecationNotice } from '../components/terminal-pane/attention-deprecation/terminal-attention-deprecation-notice'
import { useLegacyChatRenameMigration } from '../runtime/native-chat/naming/legacy-chat-rename-migration'
import { useBrowserClientHostedDownloadNotices } from '../components/browser-pane/navigate/browser-client-hosted-download-notices'
import { useBotFollowUpsChangeNotice } from '../components/bots/settings-view/bot-follow-ups-change-notice'
import { useCodexTerminalServerIsolationNotice } from '../components/terminal-pane/provider-notices/codex-server-isolation/codex-terminal-server-isolation-notice'
import { useClaudeThemeSyncOffer } from '../components/terminal-pane/provider-notices/claude-theme-sync/claude-theme-sync-offer'
import { usePerfNotices } from '../components/perf-notices/use-perf-notices'
import { useVisibleHostedReviewRefresh } from '../store/slices/hosted-review/refresh/use-visible-hosted-review-refresh'
import { useOutdatedServerNotice } from '../runtime/hosts/updates/use-outdated-servers'
import { useProfileStateSaveDelayNotice } from './storage/use-profile-state-save-delay-notice'

/** Notices and store-reconciling services that tolerate mounting a chunk load after first paint. */
export default function AppShellDeferredServices(): null {
  const workspaceSessionReady = useAppStoreKey('workspaceSessionReady')
  const persistedUIReady = useAppStoreKey('persistedUIReady')

  useLegacyChatRenameMigration()
  useProfileStateSaveDelayNotice()
  useOutdatedServerNotice()
  useVisibleHostedReviewRefresh({ enabled: workspaceSessionReady })
  useReadOnScreenAttention()
  useOsc52ClipboardDefaultOnNotice(persistedUIReady)
  useWindowsTerminalFontWeightNotice(persistedUIReady)
  useTerminalAttentionDeprecationNotice(persistedUIReady)
  useBrowserClientHostedDownloadNotices()
  useCodexTerminalServerIsolationNotice()
  useBotFollowUpsChangeNotice()
  useClaudeThemeSyncOffer()
  usePerfNotices()
  return null
}
