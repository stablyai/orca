// The live `run` command's order, kept testable: the target pin (l12-scratch-pin.ts) is checked before
// the harness exists, so no worker-start can reach a host for an unpinned repository. Evidence is
// written after every change, so an interrupted run still names its attempts and scratch refs.
import type { L12RunEvidence } from './l12-evidence'
import { runL12, type L12Harness, type L12Options, type L12Run } from './l12-driver'

export type L12LiveDeps = {
  /** Throws unless the target is pinned; returns leftover scratch refs, which are only listed. */
  verify(): Promise<{ leftovers: string[] }>
  createHarness(): L12Harness
  runs: L12Run[]
  options: L12Options
  write(run: L12Run, evidence: L12RunEvidence): string
  log(line: string): void
}

export async function runL12Live(deps: L12LiveDeps): Promise<boolean> {
  const { leftovers } = await deps.verify()
  if (leftovers.length > 0) {
    deps.log(
      `Scratch refs from an earlier run (left in place; cleanup-branches --evidence <its file> --apply removes them): ${leftovers.join(', ')}`
    )
  }
  const harness = deps.createHarness()
  let ok = true
  for (const run of deps.runs) {
    let file = ''
    const evidence = await runL12(run, harness, deps.options, (e) => {
      file = deps.write(run, e)
    })
    file = deps.write(run, evidence)
    ok &&= evidence.ok
    deps.log(`${run} (${harness.host}): ${evidence.ok ? 'PASS' : 'FAIL'}  ${file}`)
    for (const check of evidence.checks.filter((c) => !c.ok)) {
      deps.log(`  failed: ${check.name}${check.detail ? ` (${check.detail})` : ''}`)
    }
    const made = [...evidence.pushedBranches, ...evidence.scratchRefs]
    if (made.length > 0) {
      deps.log(
        `  made: ${made.join(', ')} (cleanup-branches --evidence ${file} --apply removes them)`
      )
    }
  }
  return ok
}
