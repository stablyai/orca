import { runProcess } from '@orca/process-host'

export type Launchctl = (args: string[]) => Promise<{ code: number | null; output: string }>

export const runLaunchctl: Launchctl = async (args) => {
  const result = await runProcess({ program: '/bin/launchctl', args, timeoutMs: 30_000 })
  return { code: result.code, output: `${result.stdout}${result.stderr}`.trim() }
}

const escapeXml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const string = (text: string): string => `<string>${escapeXml(text)}</string>`

/** Holds paths only: the DSN and token stay in the env file. */
export function launchAgentPlist(agent: {
  label: string
  programArguments: string[]
  logFile: string
  searchPath: string
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(agent.label)}
  <key>ProgramArguments</key>
  <array>
    ${agent.programArguments.map(string).join('\n    ')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>${string(agent.searchPath)}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
  </dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key>${string(agent.logFile)}
  <key>StandardErrorPath</key>${string(agent.logFile)}
</dict>
</plist>
`
}
