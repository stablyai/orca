import { expect, it } from 'vitest'
import { prepareSkippedOnboardingPreferences } from './onboarding-flow-state'

it("shows a settings write failure without Electron's IPC wrapper", async () => {
  const errors: (string | null)[] = []
  const applied = await prepareSkippedOnboardingPreferences({
    currentStepId: 'theme',
    lookBeforePreview: null,
    settingsTheme: 'dark',
    selectedAgent: null,
    agentSurface: 'terminal',
    settings: null,
    setTheme: () => {},
    applyTheme: () => {},
    updateSettings: async () => {
      throw new Error("Error invoking remote method 'settings:update': Error: EACCES")
    },
    setError: (message) => errors.push(message)
  })

  expect(applied).toBe(false)
  expect(errors).toEqual(['EACCES'])
})
