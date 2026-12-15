import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

// One whole sentence per non-ready setup state; unknown states keep the stored English.
const SETUP_STATE_COPY: Record<string, (t: Translate) => string> = {
  'not-set-up': (t) =>
    t(
      'automations.runFailures.projectSetupState.notSetUp',
      'The project is not set up on the selected automation host.'
    ),
  'setting-up': (t) =>
    t(
      'automations.runFailures.projectSetupState.settingUp',
      'The project is still being set up on the selected automation host.'
    ),
  error: (t) =>
    t(
      'automations.runFailures.projectSetupState.error',
      'Project setup failed on the selected automation host.'
    ),
  unsupported: (t) =>
    t(
      'automations.runFailures.projectSetupState.unsupported',
      'The selected automation host does not support this project.'
    )
}

export function projectHostSetupStateCopy(
  setupState: string,
  t: Translate = translate
): string | null {
  return Object.hasOwn(SETUP_STATE_COPY, setupState) ? SETUP_STATE_COPY[setupState](t) : null
}
