import type { RuntimeAccountController } from '../agent-session/environment/runtime-account-controller'
import type { RuntimeAiVaultCommands } from '../integrations/ai-vault/runtime-ai-vault-commands'
import type { RuntimeBrowserDriverController } from '../browser/driver/runtime-browser-driver-controller'
import type { RuntimeMessageWaiters } from '../orchestration/mailbox/runtime-message-waiters'
import type { RuntimeMobileDictationController } from '../speech/runtime-mobile-dictation-controller'
import type { RuntimeMobileSpeechCatalog } from '../speech/runtime-mobile-speech-catalog'
import type { LazyMobileSpeechOwners } from '../speech/lazy-mobile-speech-owners'
import type { RuntimeDictationVocabularyController } from '../speech/runtime-dictation-vocabulary-controller'
import type { RuntimeNativeChatDraftResolutions } from '../agent-session/launch/runtime-native-chat-draft-resolutions'
import type { RuntimeSessionSearchSettingsController } from '../integrations/ai-vault/runtime-session-search-settings'

export type RuntimeServiceCommandSurface = {
  listAiVaultSessions: RuntimeAiVaultCommands['list']
  resolveAiVaultSessionTitles: RuntimeAiVaultCommands['resolveTitles']
  prepareAiVaultSessionResume: RuntimeAiVaultCommands['prepare']
  deleteAiVaultSession: RuntimeAiVaultCommands['delete']
  setSessionSearchEnabled: RuntimeSessionSearchSettingsController['setEnabled']
  notifyNativeChatLaunchDraftResolved: RuntimeNativeChatDraftResolutions['notify']
  listMobileSpeechModels: RuntimeMobileSpeechCatalog['list']
  downloadMobileSpeechModel: RuntimeMobileSpeechCatalog['download']
  deleteMobileSpeechModel: RuntimeMobileSpeechCatalog['delete']
  configureMobileDictation: RuntimeMobileSpeechCatalog['configure']
  getOpenAiSpeechKeyStatus: RuntimeMobileSpeechCatalog['openAiKeyStatus']
  setOpenAiSpeechKey: RuntimeMobileSpeechCatalog['setOpenAiKey']
  clearOpenAiSpeechKey: RuntimeMobileSpeechCatalog['clearOpenAiKey']
  startMobileDictation: RuntimeMobileDictationController['start']
  feedMobileDictation: RuntimeMobileDictationController['feed']
  finishMobileDictation: RuntimeMobileDictationController['finish']
  cancelMobileDictation: RuntimeMobileDictationController['cancel']
  getDictationVocabulary: RuntimeDictationVocabularyController['getVocabulary']
  scanDictationWorkspaceSymbols: RuntimeDictationVocabularyController['scanWorkspaceSymbols']
  getAllBrowserDrivers: RuntimeBrowserDriverController['getAll']
  reclaimBrowserForDesktop: RuntimeBrowserDriverController['reclaimForDesktop']
  waitForMessage: RuntimeMessageWaiters['wait']
  notifyMessageWaiters: RuntimeMessageWaiters['notify']
  cancelMessageWaiters: RuntimeMessageWaiters['cancel']
}

type RuntimeServiceCommandOwners = {
  aiVault: Pick<RuntimeAiVaultCommands, keyof RuntimeAiVaultCommands>
  sessionSearchSettings: RuntimeSessionSearchSettingsController
  nativeChatDraftResolutions: RuntimeNativeChatDraftResolutions
  accounts: RuntimeAccountController
  mobileSpeechOwners: LazyMobileSpeechOwners
  dictationVocabulary: RuntimeDictationVocabularyController
  browserDrivers: RuntimeBrowserDriverController
  messageWaiters: RuntimeMessageWaiters
}

export function installRuntimeServiceCommandSurface(
  target: RuntimeServiceCommandSurface,
  owners: RuntimeServiceCommandOwners
): void {
  const vault = owners.aiVault
  const sessionSearchSettings = owners.sessionSearchSettings
  const drafts = owners.nativeChatDraftResolutions
  const accounts = owners.accounts
  const speechOwners = owners.mobileSpeechOwners
  const dictationVocabulary = owners.dictationVocabulary
  const browsers = owners.browserDrivers
  const waiters = owners.messageWaiters
  Object.assign(target, {
    listAiVaultSessions: vault.list.bind(vault),
    resolveAiVaultSessionTitles: vault.resolveTitles.bind(vault),
    prepareAiVaultSessionResume: vault.prepare.bind(vault),
    deleteAiVaultSession: vault.delete.bind(vault),
    setSessionSearchEnabled: sessionSearchSettings.setEnabled.bind(sessionSearchSettings),
    notifyNativeChatLaunchDraftResolved: drafts.notify.bind(drafts),
    listMobileSpeechModels: (params) =>
      speechOwners.loadMobileSpeech().then((speech) => speech.list(params)),
    downloadMobileSpeechModel: (modelId) =>
      speechOwners.loadMobileSpeech().then((speech) => speech.download(modelId)),
    deleteMobileSpeechModel: (modelId, locale) =>
      speechOwners.loadMobileSpeech().then((speech) => speech.delete(modelId, locale)),
    configureMobileDictation: (params) =>
      speechOwners.loadMobileSpeech().then((speech) => speech.configure(params)),
    getOpenAiSpeechKeyStatus: () =>
      speechOwners.loadMobileSpeech().then((speech) => speech.openAiKeyStatus()),
    setOpenAiSpeechKey: (apiKey) =>
      speechOwners.loadMobileSpeech().then((speech) => speech.setOpenAiKey(apiKey)),
    clearOpenAiSpeechKey: () =>
      speechOwners.loadMobileSpeech().then((speech) => speech.clearOpenAiKey()),
    startMobileDictation: (params) =>
      speechOwners.loadMobileDictation().then((dictation) => dictation.start(params)),
    feedMobileDictation: (params) => {
      const dictation = speechOwners.getLoadedMobileDictation()
      if (!dictation) {
        throw new Error('dictation_stream_not_started')
      }
      return dictation.feed(params)
    },
    finishMobileDictation: (params) =>
      speechOwners
        .loadMobileDictation()
        .then((dictation) => dictation.finish(params, accounts.getCommitMessageAgentEnvironment())),
    cancelMobileDictation: (params) =>
      speechOwners.loadMobileDictation().then((dictation) => dictation.cancel(params)),
    getDictationVocabulary: dictationVocabulary.getVocabulary.bind(dictationVocabulary),
    scanDictationWorkspaceSymbols:
      dictationVocabulary.scanWorkspaceSymbols.bind(dictationVocabulary),
    getAllBrowserDrivers: browsers.getAll.bind(browsers),
    reclaimBrowserForDesktop: browsers.reclaimForDesktop.bind(browsers),
    waitForMessage: waiters.wait.bind(waiters),
    notifyMessageWaiters: waiters.notify.bind(waiters),
    cancelMessageWaiters: waiters.cancel.bind(waiters)
  } satisfies Partial<RuntimeServiceCommandSurface>)
}
