import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '#shared/agent-accounts/automatic-switch-providers'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { AGENT_SESSION_USAGE_LIMIT_AUTO_CONTINUE_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import {
  useChatSettingsOwnPermissions,
  useStructuredAgentSessionHostCapabilityState,
  useStructuredAgentSessionHostQueuesMessages
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ChatPermissionSetting } from './ChatPermissionSetting'
import { NativeChatShellEnvironmentSetting } from './NativeChatShellEnvironmentSetting'
import { NativeChatIdleStopSetting } from './NativeChatIdleStopSetting'
import { NativeChatSendShortcutSetting } from './NativeChatSendShortcutSetting'
import { NativeChatEscapeStopSetting } from './NativeChatEscapeStopSetting'
import { getNativeChatSendShortcutLabel } from '@/lib/keyboard/native-chat-send-shortcut-label'
import { nativeChatSendShortcut } from '../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { nativeChatQueueFollowUps } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import {
  nativeChatLinksBareGitHubReferences,
  nativeChatMarksNewMessages,
  nativeChatScrollsToLatestOnSend
} from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { ChatPromptSuggestionsSetting } from './ChatPromptSuggestionsSetting'
import { needsPromptHistory } from '@/components/native-chat/prompt-history/prompt-history-offer'
import { setPromptHistoryEnabled } from '@/components/native-chat/prompt-history/prompt-history'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { NativeChatHostSwitchSetting } from './NativeChatHostSwitchSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getChatBehaviorEntriesByKey, getChatBehaviorTitle } from './chat-behavior-search'
import { getChatPermissionSearchEntry } from './chat-permission-search'
import { matchesSettingsSearch } from '../search/settings-search'
import { showsPickedHostRow } from '../host-scope/picked-host-rows'

// Edit this machine’s runtime; older paired hosts ignore queueing and send follow-ups immediately.
const STRUCTURED_CHAT_HOST: RuntimeClientTarget = { kind: 'local' }

type ChatBehaviorSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  /** The host picked in Settings; host-run switches read and write it. */
  hostScope: SettingsHostScope
  forceVisible?: boolean
}

export function ChatBehaviorSetting({
  settings,
  updateSettings,
  hostScope,
  forceVisible = false
}: ChatBehaviorSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const typedPermissions = useChatSettingsOwnPermissions()
  const query = useAppStoreKey('settingsSearchQuery')
  // A host without the capability ignores the preference; the choice would do nothing.
  const hostQueuesMessages = useStructuredAgentSessionHostQueuesMessages(STRUCTURED_CHAT_HOST)
  const hostContinuesUsageLimits =
    useStructuredAgentSessionHostCapabilityState(
      hostScope.target,
      AGENT_SESSION_USAGE_LIMIT_AUTO_CONTINUE_RUNTIME_CAPABILITY
    ) === 'supported'
  // Only force-on locally; older remote hosts may still treat switching and auto-continue separately.
  const automaticSwitchingOn =
    hostScope.target.kind === 'local' &&
    // A provider that doesn't switch follows this choice, so it stays editable.
    AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.every((provider) =>
      isAutomaticSwitchingOn(settings, provider)
    )
  const entries = getChatBehaviorEntriesByKey()
  const promptHistoryOffered = needsPromptHistory(settings)
  const permissionEntry =
    settings.nativeChatPermissionMode === undefined
      ? null
      : getChatPermissionSearchEntry(hostScope.rows !== undefined || typedPermissions)
  const rows = [
    ...(permissionEntry ? [permissionEntry] : []),
    entries.resumeOnRestart,
    entries.idleStop,
    ...(hostContinuesUsageLimits ? [entries.autoContinueAfterUsageLimit] : []),
    entries.idleCompaction,
    entries.backgroundCompaction,
    entries.claudeArtifactTool,
    entries.sendShortcut,
    entries.escapeToStop,
    ...(hostQueuesMessages ? [entries.queueFollowUps] : []),
    entries.scrollToLatestOnSend,
    entries.markNewMessages,
    entries.linkPreviews,
    entries.bareGitHubReferences,
    entries.composerSpellcheck,
    entries.composerMarkdown,
    ...(promptHistoryOffered ? [entries.promptHistory] : []),
    entries.composerDetails,
    entries.continueInTerminalButton,
    entries.promptSuggestions,
    entries.shellEnvironment
  ].filter(({ targetSectionId }) => showsPickedHostRow(targetSectionId ?? '', hostScope.rows))
  if (!forceVisible && !matchesSettingsSearch(query, rows)) {
    return null
  }
  const sendShortcut = nativeChatSendShortcut(settings)
  const queueFollowUps = nativeChatQueueFollowUps(settings)
  const scrollToLatestOnSend = nativeChatScrollsToLatestOnSend(settings)
  const markNewMessages = nativeChatMarksNewMessages(settings)
  const linkPreviewsEnabled = settings.nativeChatLinkPreviews !== false
  const linksBareGitHubReferences = nativeChatLinksBareGitHubReferences(settings)
  const composerSpellcheckEnabled = settings.nativeChatComposerSpellcheck !== false
  const composerMarkdownEnabled = settings.nativeChatComposerMarkdown !== false
  const promptHistoryEnabled = settings.nativeChatPromptHistory !== false
  const composerDetailsShown = settings.nativeChatComposerDetails === true
  const continueInTerminalButtonShown = settings.nativeChatContinueInTerminalButton === true
  return (
    <SettingsGroup id="chat-behavior" title={getChatBehaviorTitle(t)}>
      {permissionEntry ? (
        <SearchableSetting
          {...permissionEntry}
          id="chat-permissions"
          forceVisible={forceVisible}
          className="max-w-none"
        >
          <ChatPermissionSetting
            settings={settings}
            hostScope={hostScope}
            updateSettings={updateSettings}
          />
        </SearchableSetting>
      ) : null}
      <SearchableSetting
        {...entries.resumeOnRestart}
        id={entries.resumeOnRestart.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <NativeChatHostSwitchSetting
          settings={settings}
          hostScope={hostScope}
          settingKey="nativeChatResumeWorkOnRestart"
          label={entries.resumeOnRestart.title}
          description={
            !hostScope.rows
              ? entries.resumeOnRestart.description
              : t(
                  'components.settings.nativeChat.resumeHostCopy',
                  'Continue interrupted chats when Orca restarts. After a reboot, also reopen supported terminal agents and ask those that were working to continue.'
                )
          }
          ariaLabel={t(
            'auto.components.settings.ExperimentalPane.nativeChat.resumeToggleLabel',
            'Toggle automatic resume after a restart'
          )}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.idleStop}
        id={entries.idleStop.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <NativeChatIdleStopSetting
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hostScope}
          title={entries.idleStop.title}
          description={entries.idleStop.description}
        />
      </SearchableSetting>
      {hostContinuesUsageLimits ? (
        <SearchableSetting
          {...entries.autoContinueAfterUsageLimit}
          id={entries.autoContinueAfterUsageLimit.targetSectionId}
          forceVisible={forceVisible}
          className="max-w-none"
        >
          {automaticSwitchingOn ? (
            <SettingsSwitchRow
              label={entries.autoContinueAfterUsageLimit.title}
              description={t(
                'components.settings.nativeChat.usageLimitContinueForcedBySwitching',
                'Always on while Switch accounts automatically is on.'
              )}
              checked
              disabled
              ariaLabel={entries.autoContinueAfterUsageLimit.title}
              onChange={() => {}}
            />
          ) : (
            <NativeChatHostSwitchSetting
              settings={settings}
              hostScope={hostScope}
              settingKey="nativeChatAutoContinueAfterUsageLimit"
              label={entries.autoContinueAfterUsageLimit.title}
              description={entries.autoContinueAfterUsageLimit.description}
              ariaLabel={t(
                'components.settings.nativeChat.usageLimitContinueToggleLabel',
                'Toggle continuing chats when a usage limit resets'
              )}
            />
          )}
        </SearchableSetting>
      ) : null}
      <SearchableSetting
        {...entries.idleCompaction}
        id={entries.idleCompaction.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <NativeChatHostSwitchSetting
          settings={settings}
          hostScope={hostScope}
          settingKey="nativeChatIdleCompaction"
          label={entries.idleCompaction.title}
          description={entries.idleCompaction.description}
          ariaLabel={t(
            'components.settings.nativeChat.idleCompactionToggleLabel',
            'Toggle compacting idle Claude chats'
          )}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.backgroundCompaction}
        id={entries.backgroundCompaction.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <NativeChatHostSwitchSetting
          settings={settings}
          hostScope={hostScope}
          settingKey="nativeChatBackgroundCompaction"
          label={entries.backgroundCompaction.title}
          description={entries.backgroundCompaction.description}
          ariaLabel={t(
            'components.settings.nativeChat.backgroundCompactionToggleLabel',
            'Toggle background compaction'
          )}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.claudeArtifactTool}
        id={entries.claudeArtifactTool.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <NativeChatHostSwitchSetting
          settings={settings}
          hostScope={hostScope}
          settingKey="nativeChatClaudeArtifactTool"
          label={entries.claudeArtifactTool.title}
          description={entries.claudeArtifactTool.description}
          ariaLabel={entries.claudeArtifactTool.title}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.sendShortcut}
        id={entries.sendShortcut.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <NativeChatSendShortcutSetting
          settings={settings}
          updateSettings={updateSettings}
          title={entries.sendShortcut.title}
          description={entries.sendShortcut.description}
        />
      </SearchableSetting>
      <NativeChatEscapeStopSetting
        settings={settings}
        updateSettings={updateSettings}
        entry={entries.escapeToStop}
        forceVisible={forceVisible}
      />
      {hostQueuesMessages ? (
        <SearchableSetting
          {...entries.queueFollowUps}
          id={entries.queueFollowUps.targetSectionId}
          forceVisible={forceVisible}
          className="max-w-none"
        >
          <SettingsSwitchRow
            label={entries.queueFollowUps.title}
            description={
              sendShortcut === 'enter'
                ? entries.queueFollowUps.description
                : t(
                    'components.settings.nativeChat.followUpBehaviorShortcutCopy',
                    'Hold messages and images until the turn ends. {{shortcut}} reverses this for one message. With an empty box, it sends the first queued message now.',
                    { shortcut: getNativeChatSendShortcutLabel(sendShortcut, 'alternate') }
                  )
            }
            checked={queueFollowUps}
            ariaLabel={entries.queueFollowUps.title}
            onChange={() => updateSettings({ nativeChatQueueFollowUps: !queueFollowUps })}
          />
        </SearchableSetting>
      ) : null}
      <SearchableSetting
        {...entries.scrollToLatestOnSend}
        id={entries.scrollToLatestOnSend.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.scrollToLatestOnSend.title}
          description={entries.scrollToLatestOnSend.description}
          checked={scrollToLatestOnSend}
          ariaLabel={entries.scrollToLatestOnSend.title}
          onChange={() => updateSettings({ nativeChatScrollToLatestOnSend: !scrollToLatestOnSend })}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.markNewMessages}
        id={entries.markNewMessages.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.markNewMessages.title}
          description={entries.markNewMessages.description}
          checked={markNewMessages}
          ariaLabel={entries.markNewMessages.title}
          onChange={() => updateSettings({ nativeChatMarkNewMessages: !markNewMessages })}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.linkPreviews}
        id={entries.linkPreviews.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.linkPreviews.title}
          description={entries.linkPreviews.description}
          checked={linkPreviewsEnabled}
          ariaLabel={t(
            'components.settings.nativeChat.linkPreviewsToggleLabel',
            'Toggle link previews'
          )}
          onChange={() => updateSettings({ nativeChatLinkPreviews: !linkPreviewsEnabled })}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.bareGitHubReferences}
        id={entries.bareGitHubReferences.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.bareGitHubReferences.title}
          description={entries.bareGitHubReferences.description}
          checked={linksBareGitHubReferences}
          ariaLabel={entries.bareGitHubReferences.title}
          onChange={() =>
            updateSettings({ nativeChatLinkBareGitHubReferences: !linksBareGitHubReferences })
          }
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.composerSpellcheck}
        id={entries.composerSpellcheck.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.composerSpellcheck.title}
          description={entries.composerSpellcheck.description}
          checked={composerSpellcheckEnabled}
          ariaLabel={entries.composerSpellcheck.title}
          onChange={() =>
            updateSettings({ nativeChatComposerSpellcheck: !composerSpellcheckEnabled })
          }
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.composerMarkdown}
        id={entries.composerMarkdown.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.composerMarkdown.title}
          description={entries.composerMarkdown.description}
          checked={composerMarkdownEnabled}
          ariaLabel={entries.composerMarkdown.title}
          onChange={() => updateSettings({ nativeChatComposerMarkdown: !composerMarkdownEnabled })}
        />
      </SearchableSetting>
      {promptHistoryOffered ? (
        <SearchableSetting
          {...entries.promptHistory}
          id={entries.promptHistory.targetSectionId}
          forceVisible={forceVisible}
          className="max-w-none"
        >
          <SettingsSwitchRow
            label={entries.promptHistory.title}
            description={entries.promptHistory.description}
            checked={promptHistoryEnabled}
            ariaLabel={entries.promptHistory.title}
            onChange={() => void setPromptHistoryEnabled(!promptHistoryEnabled)}
          />
        </SearchableSetting>
      ) : null}
      <SearchableSetting
        {...entries.composerDetails}
        id={entries.composerDetails.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.composerDetails.title}
          checked={composerDetailsShown}
          onChange={() => updateSettings({ nativeChatComposerDetails: !composerDetailsShown })}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.continueInTerminalButton}
        id={entries.continueInTerminalButton.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.continueInTerminalButton.title}
          checked={continueInTerminalButtonShown}
          onChange={() =>
            updateSettings({ nativeChatContinueInTerminalButton: !continueInTerminalButtonShown })
          }
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.promptSuggestions}
        id={entries.promptSuggestions.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <ChatPromptSuggestionsSetting
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hostScope}
          title={entries.promptSuggestions.title}
          description={entries.promptSuggestions.description}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.shellEnvironment}
        id={entries.shellEnvironment.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <NativeChatShellEnvironmentSetting
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hostScope}
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
