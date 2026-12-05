import { PLUGIN_COMMAND_ALIAS_ACTION_IDS } from '../../../../shared/plugins/contributions/plugin-command-actions'

/** Handler-map actions the global keydown loop tries in order: plugin-replaceable ones, then built-in only. */
export const APP_COMMAND_LOOP_ACTION_IDS = [
  ...PLUGIN_COMMAND_ALIAS_ACTION_IDS,
  'workspace.nextAttention'
] as const
