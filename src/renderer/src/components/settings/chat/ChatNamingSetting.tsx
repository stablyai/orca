import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { resolveSourceControlAiForOperation } from '../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { CUSTOM_AGENT_ID } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { chatAgentNamingPath } from '../../../../../shared/source-control/ai/generation/chat-agent-naming-path'
import { isNativeChatAgent } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { AntigravityChatAuthConfig } from '../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { useId } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SourceControlActionRecipeRow } from '../source-control/SourceControlActionRecipeRow'
import { useGlobalTextActionRecipeDraft } from '../source-control/use-global-text-action-recipe-draft'
import { CustomAgentCommandField } from '../source-control/CustomAgentCommandField'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { CHAT_NAME_AGENT_SECTION_ID, getChatNamingSearchEntry } from './chat-naming-search'
import { useRemoteHostChatNaming } from './use-remote-host-chat-naming'

type ChatNamingSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
  /** The host picked in Settings; auto-name, Antigravity naming, and chat name recipe all target this host (#72122). */
  hostScope: SettingsHostScope
  onDirtyChange?: (dirty: boolean) => void
  forceVisible?: boolean
}

export function ChatNamingSetting({
  settings,
  updateSettings,
  writeSourceControlAiSettings,
  hostScope,
  onDirtyChange,
  forceVisible = false
}: ChatNamingSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const environmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null
  // The desktop pushes its switches and recipe to WSL hosts (pushWslOrcadHostChatAutoName), so they follow this computer.
  const followsThisComputer = useAppStateValue((state) =>
    state.runtimeEnvironments.some(
      (entry) => entry.id === environmentId && isWslHostRuntimeEnvironment(entry)
    )
  )
  const isRemoteHost = !followsThisComputer && environmentId !== null
  const settingOwner = followsThisComputer ? LOCAL_SETTINGS_HOST_SCOPE.target : hostScope.target
  const settingAvailable = followsThisComputer ? true : hostScope.available
  const updateFailedMessage = getHostSettingUpdateFailedMessage(hostLabel, t)

  const requestTitle = useHostSetting({
    owner: settingOwner,
    available: settingAvailable,
    settingKey: 'botRequestChatTitleFormat',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage
  })
  const autoName = useHostSetting({
    owner: settingOwner,
    available: settingAvailable,
    settingKey: 'nativeChatAutoName',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage
  })
  const antigravityNaming = useHostSetting({
    owner: settingOwner,
    available: settingAvailable,
    settingKey: 'antigravityChatNaming',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage
  })
  const remoteNaming = useRemoteHostChatNaming({
    environmentId,
    isRemoteHost,
    available: hostScope.available,
    updateFailedMessage,
    writeLocalSourceControlAiSettings: writeSourceControlAiSettings
  })

  const enabled = autoName.setting.state === 'ready' && autoName.setting.value
  const antigravityEnabled =
    antigravityNaming.setting.state === 'ready' && antigravityNaming.setting.value

  const draftOwnerKey = followsThisComputer
    ? `wsl:${environmentId}`
    : isRemoteHost
      ? `env:${environmentId}@${remoteNaming.pairingRevision ?? ''}`
      : 'local'
  const {
    config,
    recipe,
    persisted,
    value,
    dirty,
    customCommand,
    customCommandDirty,
    isSaving,
    clearDirtyOnUnmount,
    updateDraft,
    updateCustomCommandDraft,
    discard,
    save,
    saveAgent,
    appendVariable
  } = useGlobalTextActionRecipeDraft({
    actionId: 'conversationName',
    settings,
    sourceControlAiOverride: remoteNaming.remoteSourceControlAi,
    ownerKey: draftOwnerKey,
    remoteHost: isRemoteHost,
    writeSourceControlAiSettings: remoteNaming.writeRecipeSettings,
    onDirtyChange,
    onSaveError: (error) => {
      console.error('Failed to save chat name recipe', error)
      // Remote updates already toasted inside useServerSettingValue.
      if (!isRemoteHost) {
        toast.error(t('settings.chat.names.saveFailed', 'Could not save chat name settings.'))
      }
    }
  })

  const cliRecipe = value.agentArgs?.trim()
    ? resolveSourceControlAiForOperation({
        settings: {
          ...(isRemoteHost
            ? {
                defaultTuiAgent: remoteNaming.remoteSnapshot?.defaultTuiAgent ?? null,
                disabledTuiAgents: remoteNaming.remoteSnapshot?.disabledTuiAgents ?? []
              }
            : settings),
          sourceControlAi: {
            ...config,
            actions: {
              ...config.actions,
              conversationName: {
                ...recipe,
                ...value,
                ...(recipe?.agentId ? { agentId: null } : {})
              }
            }
          }
        },
        operation: 'conversationName'
      })
    : null
  const cliAgent = cliRecipe?.ok ? cliRecipe.value.params.agentId : null
  const defaultAgentLabel = cliAgent
    ? t('settings.chat.names.configuredCliAgent', 'Use configured CLI agent ({{agent}})', {
        agent:
          cliAgent === 'custom'
            ? t(
                'auto.components.settings.SourceControlAiActionRecipeDefaults.0740d30915',
                'Custom command'
              )
            : getAgentLabel(cliAgent)
      })
    : cliRecipe
      ? t('settings.chat.names.configuredCliAgentUnknown', 'Use configured CLI agent')
      : t('settings.chat.names.useChatAgent', 'Use chat agent')
  const searchEntry = getChatNamingSearchEntry()
  const followsDescription = t(
    'settings.chat.names.followsThisComputer',
    '{{host}} uses this computer’s setting. Select this computer in the Host menu to edit it.',
    { host: hostLabel }
  )
  // Skip the whole group, not just its row, so a filtered-out row leaves no titled empty card.
  if (!forceVisible && !dirty && !matchesSettingsSearch(query, [searchEntry])) {
    return null
  }
  const showAntigravityRow =
    (!isRemoteHost ||
      remoteNaming.state !== 'ready' ||
      (!recipe?.agentId && !recipe?.agentArgs?.trim())) &&
    (isRemoteHost || (!recipe?.agentId && !recipe?.agentArgs?.trim()))
  const remoteRecipeUnavailableNote =
    isRemoteHost && (!hostScope.available || remoteNaming.state === 'error')
      ? updateFailedMessage
      : isRemoteHost && remoteNaming.state === 'unsupported'
        ? getHostSettingUnsupportedNote(hostLabel, t)
        : null
  return (
    // The anchor wraps the group so navigation lands on the Chat names heading.
    <SettingsGroup id="chat-names" title={searchEntry.title}>
      <SearchableSetting
        {...searchEntry}
        forceVisible={forceVisible || dirty}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={t('settings.chat.names.enable', 'Name chats automatically')}
          description={
            followsThisComputer
              ? followsDescription
              : autoName.setting.state === 'unsupported'
                ? getHostSettingUnsupportedNote(hostLabel, t)
                : searchEntry.description
          }
          checked={enabled}
          disabled={
            followsThisComputer ||
            !hostScope.available ||
            autoName.setting.state !== 'ready' ||
            autoName.readOnly
          }
          onChange={() => void autoName.update(!enabled)}
        />
        <span ref={clearDirtyOnUnmount} />
      </SearchableSetting>
      <BotRequestTitleSetting
        requestTitle={requestTitle}
        hostLabel={hostLabel}
        followsDescription={followsThisComputer ? followsDescription : undefined}
        disabled={followsThisComputer || !hostScope.available}
      />
      {/* Manual names need it too; a chosen naming agent names Antigravity chats instead. */}
      {showAntigravityRow ? (
        <SettingsSwitchRow
          label={t('settings.chat.names.antigravity', 'Generate chat titles with Antigravity')}
          description={
            followsThisComputer
              ? followsDescription
              : antigravityNaming.setting.state === 'unsupported'
                ? getHostSettingUnsupportedNote(hostLabel, t)
                : isRemoteHost
                  ? t(
                      'settings.chat.names.antigravityRemoteHost',
                      'Antigravity names chats from the first message using {{host}}’s Antigravity account.',
                      { host: hostLabel }
                    )
                  : antigravityNamingCopy(t, settings.antigravityChatAuth?.method)
          }
          checked={antigravityEnabled}
          disabled={
            followsThisComputer ||
            !hostScope.available ||
            antigravityNaming.setting.state !== 'ready' ||
            antigravityNaming.readOnly
          }
          onChange={() => void antigravityNaming.update(!antigravityEnabled)}
        />
      ) : null}
      {enabled || dirty ? (
        <SettingsGroupDisclosure forceOpen={dirty || isSaving}>
          <div className="space-y-3 pt-1 pb-2">
            {followsThisComputer ? (
              <p className="text-[12px] text-muted-foreground">{followsDescription}</p>
            ) : remoteRecipeUnavailableNote ? (
              <p className="text-[12px] text-muted-foreground">{remoteRecipeUnavailableNote}</p>
            ) : isRemoteHost && remoteNaming.state === 'loading' ? null : (
              <>
                {recipe?.agentId === CUSTOM_AGENT_ID ||
                cliAgent === CUSTOM_AGENT_ID ||
                customCommandDirty ? (
                  <CustomAgentCommandField
                    id="chat-name-custom-command"
                    value={customCommand}
                    onChange={updateCustomCommandDraft}
                    description={t(
                      'settings.chat.names.customCommandDescription',
                      'Shared by Custom command recipes. Pass input with {prompt} or omit it to use stdin.'
                    )}
                  />
                ) : null}
                <SourceControlActionRecipeRow
                  actionId="conversationName"
                  sectionId={CHAT_NAME_AGENT_SECTION_ID}
                  source={config}
                  remoteEnvironmentId={isRemoteHost ? environmentId : undefined}
                  hostDefaultTuiAgent={
                    isRemoteHost
                      ? (remoteNaming.remoteSnapshot?.defaultTuiAgent ?? null)
                      : undefined
                  }
                  hostDisabledTuiAgents={
                    isRemoteHost
                      ? (remoteNaming.remoteSnapshot?.disabledTuiAgents ?? [])
                      : undefined
                  }
                  modelDiscoveryCatalog={isRemoteHost ? 'host' : 'this-device'}
                  onTextModelChoiceChange={(_id, modelChoice, agentArgs, modelEdits) =>
                    updateDraft({ ...value, modelChoice, agentArgs, modelEdits })
                  }
                  writeSourceControlAiSettings={remoteNaming.writeDiscoveredModels}
                  selectedAgent={recipe?.agentId ?? null}
                  defaultAgentLabel={defaultAgentLabel}
                  defaultAgentRunsPick={cliRecipe ? undefined : chatAgentRunsNamingPick}
                  defaultAgentSupportText={
                    cliRecipe && !cliRecipe.ok
                      ? cliRecipe.error
                      : cliRecipe
                        ? t(
                            'settings.chat.names.clearCliArguments',
                            'Clear CLI arguments to use each chat’s agent.'
                          )
                        : undefined
                  }
                  defaultAgentArgsPlaceholder={
                    cliAgent
                      ? undefined
                      : t(
                          'settings.chat.names.cliArgumentsPlaceholder',
                          'Optional arguments for a configured CLI naming agent'
                        )
                  }
                  draftValue={value}
                  baseValue={persisted}
                  hasUnsavedChanges={dirty}
                  isSavingTemplate={isSaving}
                  onAgentChange={(_id, selected) => void saveAgent(selected)}
                  onTemplateChange={(_id, template) =>
                    updateDraft({ ...value, commandInputTemplate: template })
                  }
                  onAgentArgsChange={(_id, agentArgs) => updateDraft({ ...value, agentArgs })}
                  onAppendVariable={(_id, variable) => appendVariable(variable)}
                  onDiscard={discard}
                  onSave={() => void save()}
                />
              </>
            )}
          </div>
        </SettingsGroupDisclosure>
      ) : null}
    </SettingsGroup>
  )
}

/** Only an agent with a chat that the recipe names runs the Chat name Model and Effort. */
function chatAgentRunsNamingPick(agent: TuiAgent): boolean {
  return isNativeChatAgent(agent) && chatAgentNamingPath(agent) === 'cli'
}

/** Where a naming run's usage lands depends on the saved Antigravity sign-in method. */
function antigravityNamingCopy(
  t: Translate,
  method: AntigravityChatAuthConfig['method'] | undefined
): string {
  switch (method) {
    case 'oauth-business':
      return t(
        'settings.chat.names.antigravityEnterprise',
        'Antigravity names chats from the first message using your Gemini Enterprise quota.'
      )
    case 'gemini-api-key':
      return t(
        'settings.chat.names.antigravityApiKey',
        'Antigravity names chats from the first message, billed to your Gemini API key.'
      )
    case 'agent-platform':
      return t(
        'settings.chat.names.antigravityAgentPlatform',
        'Antigravity names chats from the first message, billed to your Google Cloud project.'
      )
    case 'oauth-personal':
    case undefined:
      return t(
        'settings.chat.names.antigravityGoogle',
        'Antigravity names chats from the first message using your Google account’s Antigravity quota.'
      )
  }
}

function BotRequestTitleSetting({
  requestTitle,
  hostLabel,
  followsDescription,
  disabled
}: {
  requestTitle: ReturnType<typeof useHostSetting<'botRequestChatTitleFormat'>>
  hostLabel: string
  followsDescription?: string
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const titleLabelId = useId()
  return (
    <SettingsRow
      labelId={titleLabelId}
      label={t('settings.chat.names.botRequest', 'Bot request titles')}
      description={
        followsDescription
          ? followsDescription
          : requestTitle.setting.state === 'unsupported'
            ? getHostSettingUnsupportedNote(hostLabel, t)
            : t(
                'settings.chat.names.botRequestDescription',
                'Applies to new handoff and question chats. The message still shows the sender.'
              )
      }
      control={
        <Select
          value={requestTitle.setting.state === 'ready' ? requestTitle.setting.value : ''}
          disabled={disabled || requestTitle.setting.state !== 'ready' || requestTitle.readOnly}
          onValueChange={(value) => {
            if (value === 'sender-first' || value === 'subject-first' || value === 'subject-only') {
              void requestTitle.update(value)
            }
          }}
        >
          <SelectTrigger size="sm" aria-labelledby={titleLabelId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="sender-first">
              {t('settings.chat.names.senderFirst', 'Sender: Subject')}
            </SelectItem>
            <SelectItem value="subject-first">
              {t('settings.chat.names.subjectFirst', 'Subject (Sender)')}
            </SelectItem>
            <SelectItem value="subject-only">
              {t('settings.chat.names.subjectOnly', 'Subject only')}
            </SelectItem>
          </SelectContent>
        </Select>
      }
    />
  )
}
