import { app, systemPreferences } from 'electron'

/** macOS can return silent microphone streams without TCC permission; ask for it before capture. */
export async function ensureMicrophoneAccess(): Promise<void> {
  // Chromium's file-backed capture device (automated runs) never opens the real microphone.
  if (
    process.platform !== 'darwin' ||
    app.commandLine.hasSwitch('use-fake-device-for-media-stream')
  ) {
    return
  }
  if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') {
    return
  }
  await systemPreferences.askForMediaAccess('microphone')
  if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
    throw new Error(
      'Microphone access not granted. In System Settings > Privacy & Security > Microphone, ' +
        'click "+" and add the Electron app, then restart Orca.'
    )
  }
}
