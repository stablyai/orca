import type { MobileTerminalCommand } from '../../terminal/launch/mobile-terminal-startup'
import { localAgentHostPlatform } from '../../../../shared/agent-launch/startup/agent-launch-runtime'

export function paneRestartRuntimeMismatched(resume: MobileTerminalCommand): boolean {
  if (!resume.command) {
    return true
  }
  const runtime = resume.launchRuntime
  return (
    runtime !== undefined &&
    localAgentHostPlatform(runtime.platform, runtime.pty.shellOverride) !== process.platform
  )
}
