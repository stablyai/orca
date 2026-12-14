import { expect, it } from 'vitest'
import { cleanRuntimeFileListError } from './quick-open-file-list'

it("shows main's typed refusal without the IPC wrapper or its class name", () => {
  const refusal = new Error(
    "Error invoking remote method 'fs:listFiles': WslDistroStoppedError: WSL distro 'Ubuntu' is not running. Open a terminal in it to start it."
  )
  expect(cleanRuntimeFileListError(refusal)).toBe(
    "WSL distro 'Ubuntu' is not running. Open a terminal in it to start it."
  )
})
