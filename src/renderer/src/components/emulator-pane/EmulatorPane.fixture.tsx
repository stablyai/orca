import { defineFixture } from '../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import EmulatorPane from './EmulatorPane'

// Same shape the AVD launcher and scrcpy download surface: a raw path with no break points.
const LONG_ERROR =
  "Could not list emulator devices: ENOENT: no such file or directory, open '/home/user/.android/avd/Pixel_7_API_34.avd/config_with_a_very_long_directory_name.ini'"

export const longError = defineFixture({
  width: 360,
  setup: () => {
    window.api.runtime.call = async () => {
      throw new Error(LONG_ERROR)
    }
  },
  interact: (frame) => {
    const banner = frame.querySelector<HTMLElement>('[data-emulator-error]')
    if (!banner) {
      throw new Error('Expected the emulator error banner to render')
    }
    // A block's scrollWidth grows when an unbreakable line overflows it.
    if (banner.scrollWidth > banner.clientWidth + 1) {
      throw new Error('The emulator error must wrap inside the pane')
    }
  },
  render: () => (
    <ConfirmationDialogProvider>
      <EmulatorPane worktreeId="fixture-worktree" isActive={false} />
    </ConfirmationDialogProvider>
  )
})
