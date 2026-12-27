import { runInlineScript } from '#shared/runtime/inline-script'
import { POSIX_PROVIDER_SUPERVISOR_SCRIPT } from './provider-process-supervisor'

/** An AOT program's `provider-supervisor -- <command> [...args]`, which `supervisedPosixLaunch` starts. */
export function superviseProvider(): void {
  runInlineScript(POSIX_PROVIDER_SUPERVISOR_SCRIPT, process.argv.slice(4))
}
