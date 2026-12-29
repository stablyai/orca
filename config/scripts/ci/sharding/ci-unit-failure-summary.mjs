import { appendFileSync, readFileSync } from 'node:fs'

function failedTestCommands() {
  const report = JSON.parse(readFileSync('ci-shards/unit-timings.json', 'utf8'))
  if (
    report.runId !== process.env.GITHUB_RUN_ID ||
    report.runAttempt !== process.env.GITHUB_RUN_ATTEMPT
  ) {
    return []
  }
  // Only print paths safe to paste into both POSIX shells and PowerShell.
  const testPath = /^(?:\w[\w.-]*\/)*\w[\w.-]*\.(?:test|spec)\.[cm]?[jt]sx?$/
  return Object.keys(report.results)
    .filter((file) => report.results[file] === 'failed' && testPath.test(file))
    .sort()
    .map((file) => `pnpm test ${file} --maxWorkers=2`)
}

try {
  const commands = failedTestCommands()
  if (commands.length) {
    console.log(['Rerun failed test files from the repository root', ...commands].join('\n'))
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        ['### Rerun failed test files', '', '```sh', ...commands, '```', ''].join('\n')
      )
    }
  }
} catch (error) {
  console.warn(`Could not report failing test files: ${error.code ?? 'invalid timing report'}`)
}
