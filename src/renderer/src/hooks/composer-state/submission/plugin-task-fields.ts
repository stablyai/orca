import type { QuickCreationRequestInput, QuickSubmitOptions } from './quick-creation-request'

// Why its own module: upstream keeps quick-creation-execution.ts at max-lines, so the fields a
// plugin task adds are read from the submit options here.

/** Launch inputs and the plugin task a quick-create startup plan takes from the submit options. */
export function pluginTaskStartup(options: QuickSubmitOptions | undefined): {
  launchInputs: QuickSubmitOptions['launchInputs']
  legacyLaunchInputs: QuickSubmitOptions['legacyLaunchInputs']
  pluginTask: QuickSubmitOptions | undefined
} {
  return {
    launchInputs: options?.launchInputs,
    legacyLaunchInputs: options?.legacyLaunchInputs,
    pluginTask: options
  }
}

/** Launch inputs and the plugin task link a quick-create request takes from the submit options. */
export function pluginTaskRequest(
  options: QuickSubmitOptions | undefined
): Pick<QuickCreationRequestInput, 'launchInputs' | 'legacyLaunchInputs' | 'linkedPluginTask'> {
  return {
    launchInputs: options?.launchInputs,
    legacyLaunchInputs: options?.legacyLaunchInputs,
    linkedPluginTask: options?.linkedPluginTask
  }
}
