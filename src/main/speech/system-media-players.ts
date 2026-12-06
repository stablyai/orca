import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

/** Pauses only media that is playing and names what it paused, so resume restarts exactly that. Never rejects. */
export type SystemMediaPlayers = {
  pausePlaying: () => Promise<string[]>
  resume: (paused: readonly string[]) => Promise<void>
}

const MEDIA_COMMAND_TIMEOUT_MS = 5_000
const DBUS_REPLY_TIMEOUT_MS = 2_000

/** stdout of a zero exit; null for any failure, including a missing program. */
async function run(
  program: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; allowPartialOnTimeout?: boolean } = {}
): Promise<string | null> {
  try {
    const result = await runProcess({
      program,
      args,
      env: options.env,
      timeoutMs: MEDIA_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024
    })
    if (result.code === 0 && !result.timedOut) {
      return result.stdout
    }
    if (options.allowPartialOnTimeout && result.timedOut && result.stdout.length > 0) {
      return result.stdout
    }
    return null
  } catch {
    return null
  }
}

// macOS 15.4+ closed MediaRemote to other apps, but osascript may still use it.
// Reading the state after a command is a round trip that delivers the command before osascript exits.
const MAC_MEDIA_REMOTE = [
  'ObjC.import("Foundation")',
  '$.NSBundle.bundleWithPath("/System/Library/PrivateFrameworks/MediaRemote.framework").load',
  'ObjC.bindFunction("MRMediaRemoteSendCommand", ["bool", ["int", "id"]])',
  'const request = $.NSClassFromString("MRNowPlayingRequest")',
  'function send(command) { const sent = $.MRMediaRemoteSendCommand(command, $()); request.localIsPlaying; return sent }'
].join(';')
const MAC_NOW_PLAYING = 'now-playing'
// MediaRemote commands: 0 is play, 1 is pause.
const MAC_PAUSE_SCRIPT = `${MAC_MEDIA_REMOTE};request.localIsPlaying && send(1) ? "${MAC_NOW_PLAYING}" : ""`
const MAC_PLAY_SCRIPT = `${MAC_MEDIA_REMOTE};send(0);""`

const runJxa = (script: string): Promise<string | null> =>
  run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script])

const macPlayers: SystemMediaPlayers = {
  pausePlaying: async () =>
    (await runJxa(MAC_PAUSE_SCRIPT))?.trim() === MAC_NOW_PLAYING ? [MAC_NOW_PLAYING] : [],
  resume: async () => {
    await runJxa(MAC_PLAY_SCRIPT)
  }
}

// Windows PowerShell 5.1 awaits WinRT through AsTask; the assembly is only loaded, nothing is compiled.
const GSMTC_SESSIONS = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
} | Select-Object -First 1
function Await($operation, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  if (-not $task.Wait(3000)) { return $null }
  $task.Result
}
$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$manager = Await ($managerType::RequestAsync()) $managerType
if (-not $manager) { return }
$sessions = $manager.GetSessions()
`
// Emit each paused app id immediately as a JSON string line so already-paused players survive a later timeout.
const GSMTC_PAUSE_SCRIPT = `${GSMTC_SESSIONS}
foreach ($session in $sessions) {
  try {
    if ($session.GetPlaybackInfo().PlaybackStatus -eq 'Playing' -and (Await ($session.TryPauseAsync()) ([bool]))) {
      $id = $session.SourceAppUserModelId
      if ($id) { ConvertTo-Json -Compress -InputObject $id }
    }
  } catch {}
}`
// App ids arrive through the environment so they never become script text.
const GSMTC_RESUME_SCRIPT = `${GSMTC_SESSIONS}
$ids = @(ConvertFrom-Json $env:ORCA_RESUME_MEDIA_APPS)
foreach ($session in $sessions) {
  try {
    if ($ids -contains $session.SourceAppUserModelId) { [void](Await ($session.TryPlayAsync()) ([bool])) }
  } catch {}
}`

const runPowerShell = (
  script: string,
  options: { env?: NodeJS.ProcessEnv; allowPartialOnTimeout?: boolean } = {}
): Promise<string | null> =>
  run(windowsPowerShellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], options)

/** JSON-encoded app id lines emitted by GSMTC_PAUSE_SCRIPT; ignores partial trailing lines on timeout. */
export function parseWindowsPausedAppIds(output: string | null): string[] {
  const ids = new Set<string>()
  for (const line of (output ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === 'string' && parsed.length > 0) {
        ids.add(parsed)
      }
    } catch {
      // Ignore a truncated line if PowerShell timed out mid-write.
    }
  }
  return [...ids]
}

const windowsPlayers: SystemMediaPlayers = {
  pausePlaying: async () =>
    parseWindowsPausedAppIds(
      await runPowerShell(GSMTC_PAUSE_SCRIPT, { allowPartialOnTimeout: true })
    ),
  resume: async (paused) => {
    await runPowerShell(GSMTC_RESUME_SCRIPT, {
      env: {
        ...process.env,
        ORCA_RESUME_MEDIA_APPS: JSON.stringify(paused)
      }
    })
  }
}

const MPRIS_PATH = '/org/mpris/MediaPlayer2'
const PLAYERCTL_PREFIX = 'playerctl:'
const PLAYERCTL_NAME_RE = /^[A-Za-z0-9_.-]+$/

const dbusCall = (dest: string, path: string, method: string, ...args: string[]) =>
  run('dbus-send', [
    '--session',
    '--print-reply',
    `--reply-timeout=${DBUS_REPLY_TIMEOUT_MS}`,
    `--dest=${dest}`,
    path,
    method,
    ...args
  ])

/** MPRIS bus names in a `dbus-send --print-reply` ListNames reply. */
export function parseMprisPlayerNames(listNamesReply: string | null): string[] {
  return [
    ...(listNamesReply ?? '').matchAll(/string "(org\.mpris\.MediaPlayer2\.[A-Za-z0-9_.-]+)"/g)
  ].map((match) => match[1])
}

/** Whether a `dbus-send --print-reply` PlaybackStatus reply says Playing. */
export function isMprisPlaying(playbackStatusReply: string | null): boolean {
  return /variant\s+string "Playing"/.test(playbackStatusReply ?? '')
}

/** Player instances currently Playing from `playerctl --all-players --format '{{playerInstance}}\t{{status}}' status`. */
export function parsePlayerctlPlayingNames(output: string | null): string[] {
  const names = new Set<string>()
  for (const line of (output ?? '').split(/\r?\n/)) {
    const tab = line.indexOf('\t')
    if (tab <= 0) {
      continue
    }
    const name = line.slice(0, tab).trim()
    const status = line.slice(tab + 1).trim()
    if (status === 'Playing' && PLAYERCTL_NAME_RE.test(name)) {
      names.add(name)
    }
  }
  return [...names]
}

async function pauseViaPlayerctl(): Promise<string[]> {
  const statusOutput = await run('playerctl', [
    '--all-players',
    '--format',
    '{{playerInstance}}\t{{status}}',
    'status'
  ])
  const playing = parsePlayerctlPlayingNames(statusOutput)
  const paused = await Promise.all(
    playing.map(async (name) => {
      const reply = await run('playerctl', [`--player=${name}`, 'pause'])
      return reply === null ? null : `${PLAYERCTL_PREFIX}${name}`
    })
  )
  return paused.filter((name): name is string => name !== null)
}

const linuxPlayers: SystemMediaPlayers = {
  pausePlaying: async () => {
    const listReply = await dbusCall(
      'org.freedesktop.DBus',
      '/org/freedesktop/DBus',
      'org.freedesktop.DBus.ListNames'
    )
    if (listReply === null) {
      return pauseViaPlayerctl()
    }
    const names = parseMprisPlayerNames(listReply)
    const paused = await Promise.all(
      names.map(async (name) => {
        const status = await dbusCall(
          name,
          MPRIS_PATH,
          'org.freedesktop.DBus.Properties.Get',
          'string:org.mpris.MediaPlayer2.Player',
          'string:PlaybackStatus'
        )
        if (!isMprisPlaying(status)) {
          return null
        }
        const reply = await dbusCall(name, MPRIS_PATH, 'org.mpris.MediaPlayer2.Player.Pause')
        return reply === null ? null : name
      })
    )
    return paused.filter((name): name is string => name !== null)
  },
  resume: async (paused) => {
    await Promise.all(
      paused.map((entry) =>
        entry.startsWith(PLAYERCTL_PREFIX)
          ? run('playerctl', [`--player=${entry.slice(PLAYERCTL_PREFIX.length)}`, 'play'])
          : dbusCall(entry, MPRIS_PATH, 'org.mpris.MediaPlayer2.Player.Play')
      )
    )
  }
}

export function systemMediaPlayersFor(platform: NodeJS.Platform): SystemMediaPlayers | null {
  if (platform === 'darwin') {
    return macPlayers
  }
  if (platform === 'win32') {
    return windowsPlayers
  }
  return platform === 'linux' ? linuxPlayers : null
}
