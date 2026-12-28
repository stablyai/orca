import { app } from 'electron'

export function enableLinuxSpeechSynthesis(): void {
  if (process.platform === 'linux') {
    // Chromium leaves speechSynthesis voiceless on Linux unless speech-dispatcher is opted in; read-aloud needs it.
    app.commandLine.appendSwitch('enable-speech-dispatcher')
  }
}
