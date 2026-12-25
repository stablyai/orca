// Japanese overrides for English values whose translation depends on the call site.
export const JA_KEY_OVERRIDES = {
  'auto.components.automations.AutomationsPage.1b586f0e2b': { ja: 'の' },
  // Bare "Open" is the PR state elsewhere; these are the action, as ko/zh/es render it.
  'auto.components.browser.pane.BrowserPane.756bfc25c9': { ja: '開く' },
  'components.native-chat.importDone.open': { ja: '開く' },
  // Exit-code label, not the verb "leave"; matches setupExitCode's 終了コード.
  'components.native-chat.tool.exitCode': { ja: '終了コード {{value0}}' }
}
