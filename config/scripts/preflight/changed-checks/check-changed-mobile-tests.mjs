import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

const CMD_CARET_ESCAPED = /[\s"%!^&|<>()[\]`;,=*?]/

// Worst case in UTF-16 code units, including quotes, separators, and two layers of caret escaping.
export function cmdEscapedLength(file) {
  let length = 9
  for (const char of file) {
    length += char === '"' ? 6 : CMD_CARET_ESCAPED.test(char) ? 4 : char === '\\' ? 2 : char.length
  }
  return length
}

export function unreportedMobileTests(directory, files, report, platform = process.platform) {
  const paths = platform === 'win32' ? path.win32 : path
  const key = (file) => {
    const resolved = paths.resolve(directory, file)
    return platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const collected = new Set((report.testResults ?? []).map(({ name }) => key(name)))
  return files.filter((file) => !collected.has(key(file)))
}

export async function runMobileTests({ root, env, runProcess, timeoutMs }, files, workers) {
  const directory = path.join(root, 'mobile')
  const vitest = path.join(directory, 'node_modules', 'vitest', 'vitest.mjs')
  if (!statSync(vitest, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(
      'Mobile Vitest is missing. Run `pnpm --dir mobile install --frozen-lockfile` and rerun.'
    )
  }
  const scratch = mkdtempSync(path.join(tmpdir(), 'orca-check-changed-mobile-'))
  try {
    const reportFile = path.join(scratch, 'results.json')
    // Direct Node invocation keeps metacharacters out of the Windows shell.
    const result = await runProcess(
      {
        program: process.execPath,
        args: [
          vitest,
          'run',
          '--config',
          'vitest.config.ts',
          workers,
          '--reporter=default',
          '--reporter=json',
          `--outputFile=${reportFile}`,
          ...files.map((file) => `./${file}`)
        ],
        cwd: directory,
        env,
        timeoutMs
      },
      'tail'
    )
    if (result.code !== 0 || result.timedOut) {
      return result
    }
    let report
    try {
      report = JSON.parse(readFileSync(reportFile, 'utf8'))
    } catch (error) {
      throw new Error(`Could not read the mobile Vitest JSON report: ${error.message}`)
    }
    const missing = unreportedMobileTests(realpathSync(directory), files, report)
    if (missing.length > 0) {
      throw new Error(['Mobile Vitest did not report these selected files:', ...missing].join('\n'))
    }
    return result
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
