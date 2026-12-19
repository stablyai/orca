import { describe, expect, it } from 'vitest'
import { createSystemMediaPause } from './system-media-pause'
import {
  isMprisPlaying,
  parseMprisPlayerNames,
  parsePlayerctlPlayingNames,
  parseWindowsPausedAppIds
} from './system-media-players'

describe('createSystemMediaPause', () => {
  it('resumes exactly what the first pause stopped, even when a resume and a second pause arrive mid-pause', async () => {
    const events: string[] = []
    let finishPause: (paused: string[]) => void = () => undefined
    const playersPaused = new Promise<string[]>((resolve) => (finishPause = resolve))
    const pause = createSystemMediaPause({
      pausePlaying: () => {
        events.push('pause')
        return playersPaused
      },
      resume: async (paused) => {
        events.push(`resume ${paused.join(',')}`)
      }
    })

    const first = pause.pause()
    const second = pause.pause()
    const resumed = pause.resume()
    finishPause(['spotify', 'chrome'])

    // The second pause finds the first still held, so it never pauses again and forgets nothing.
    expect(await first).toBe(true)
    expect(await second).toBe(false)
    await resumed
    await pause.resume()
    expect(events).toEqual(['pause', 'resume spotify,chrome'])
  })
})

describe('system media player output parsers', () => {
  it('reads player names and the Playing status from dbus-send output', () => {
    const listNames = `method return time=1.0 sender=org.freedesktop.DBus -> destination=:1.9 serial=3 reply_serial=2
   array [
      string "org.freedesktop.DBus"
      string ":1.7"
      string "org.mpris.MediaPlayer2.spotify"
      string "org.mpris.MediaPlayer2.chromium.instance1234"
   ]`
    expect(parseMprisPlayerNames(listNames)).toEqual([
      'org.mpris.MediaPlayer2.spotify',
      'org.mpris.MediaPlayer2.chromium.instance1234'
    ])
    expect(isMprisPlaying('method return time=1.0\n   variant       string "Playing"')).toBe(true)
    expect(isMprisPlaying('method return time=1.0\n   variant       string "Paused"')).toBe(false)
    expect(isMprisPlaying(null)).toBe(false)
  })

  it('preserves already-emitted Windows app ids and ignores a truncated trailing line', () => {
    const partialStdout = '"Spotify.exe"\r\n"chrome.exe"\r\n"Spotify.exe"\r\n"trunc'
    expect(parseWindowsPausedAppIds(partialStdout)).toEqual(['Spotify.exe', 'chrome.exe'])
    expect(parseWindowsPausedAppIds(null)).toEqual([])
  })

  it('reads only Playing player instances from playerctl status output', () => {
    const output =
      'spotify\tPlaying\nfirefox.instance_1\tPaused\nfirefox.instance_2\tPlaying\nbad name\tPlaying\n'
    expect(parsePlayerctlPlayingNames(output)).toEqual(['spotify', 'firefox.instance_2'])
    expect(parsePlayerctlPlayingNames(null)).toEqual([])
  })
})
