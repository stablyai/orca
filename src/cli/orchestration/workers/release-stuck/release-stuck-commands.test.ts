import { describe, expect, it } from 'vitest'
import {
  normalizeCommandPositionals,
  parseArgs,
  validateCommandAndFlags
} from '../../../arguments/args'
import { specPaths } from '../../../discovery/command-spec'
import { COMMAND_SPECS } from '../../../specs'
import {
  confirmArgv,
  releaseOneArgv,
  requestShowArgv,
  workerShowArgv
} from './release-stuck-commands'
import { renderPreview } from './release-stuck-preview-text'
import { emptyStuckPlan } from './release-stuck-plan'
import { resolveReleaseStuckTarget, type ReleaseStuckTarget } from './release-stuck-target'

const PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

/** The CLI's own parse and validation, as main() runs them before dispatch. */
function parseAsCli(argv: string[]) {
  const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, PATHS, COMMAND_SPECS))
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  return parsed
}

const TARGETS: ReleaseStuckTarget[] = [
  { kind: 'local' },
  { kind: 'environment', selector: 'build env' },
  { kind: 'pairing' },
  { kind: 'pairing', runtimeId: '7f3a2b1c-0000-4000-8000-000000000000' }
]

describe('commands printed by worker-release-stuck', () => {
  it('only use flags each command accepts, and keep the target', () => {
    for (const target of TARGETS) {
      const printed = [
        confirmArgv(target, 'run_x', 200),
        workerShowArgv(target, 'ctx_a'),
        requestShowArgv(target, 'req_1'),
        ...(releaseOneArgv(target) ? [releaseOneArgv(target)!] : [])
      ]
      for (const argv of printed) {
        const parsed = parseAsCli(argv)
        const routed = resolveReleaseStuckTarget({
          flags: parsed.flags,
          isRemote: target.kind !== 'local',
          environmentSelector: target.kind === 'environment' ? 'env_id' : null
        })
        expect(routed.kind).toBe(target.kind)
        if (target.kind === 'local') {
          expect(parsed.flags.get('environment')).toBe('local')
        }
      }
      expect(parseAsCli(confirmArgv(target, undefined, undefined)).flags.get('yes')).toBe(true)
    }
    expect(releaseOneArgv({ kind: 'pairing' })).toBeNull()
    expect(
      parseAsCli(confirmArgv({ kind: 'pairing' }, 'run_x', undefined)).flags.get('expect-paired')
    ).toBe(true)
    expect(() =>
      parseAsCli([...workerShowArgv({ kind: 'local' }, 'ctx_a'), '--expect-paired'])
    ).toThrow()
  })

  it('never prints a pairing code', () => {
    const plan = emptyStuckPlan()
    plan.total = 3
    plan.candidates.push('ctx_a', 'ctx_b')
    plan.excluded.running_now.push('ctx_live')
    const text = renderPreview({
      plan,
      target: { kind: 'pairing' },
      run: 'run_x',
      limit: undefined,
      fallback: false
    })
    expect(text).toMatch(/--pairing-code \S*<paste code>\S* --expect-paired --yes/)
    expect(text.replace(/\s+/g, ' ')).toContain(
      'worker-release --dispatch <id> and the same --pairing-code'
    )
    expect(text).not.toMatch(/orca:\/\/pair/)
  })
})
