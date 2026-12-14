import { describe, expect, it } from 'vitest'
import { runOnboardingFeatureSetup } from './onboarding-feature-setup'

describe('runOnboardingFeatureSetup', () => {
  it("shows the main-process reason without Electron's IPC wrapper", async () => {
    const result = await runOnboardingFeatureSetup(
      { browserUse: false, computerUse: true, orchestration: false, linearTickets: false },
      {
        getComputerUsePermissionStatus: async () => {
          throw new Error(
            "Error invoking remote method 'computerUsePermissions:getStatus': Error: helper unavailable"
          )
        },
        openComputerUsePermissionSetup: async () => ({
          platform: 'linux',
          helperAppPath: null,
          openedSettings: false,
          launchedHelper: false
        }),
        setStorageItem: () => {},
        removeStorageItem: () => {},
        notifyOrchestrationStateChanged: () => {},
        setBrowserUseEnabled: async () => {}
      }
    )

    expect(result.warnings).toEqual([{ featureId: 'computerUse', message: 'helper unavailable' }])
  })
})
