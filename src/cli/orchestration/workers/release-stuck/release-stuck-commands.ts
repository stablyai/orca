import { renderOrchestrationArgv } from '../../agent-view'
import { targetArgv, type ReleaseStuckTarget } from './release-stuck-target'

/** Every command this tool prints, as argv, so tests can run each through the real CLI parser. */
export function confirmArgv(
  target: ReleaseStuckTarget,
  run: string | undefined,
  limit: number | undefined
): string[] {
  return [
    'orchestration',
    'worker-release-stuck',
    ...(run ? ['--run', run] : []),
    ...(limit !== undefined ? ['--limit', String(limit)] : []),
    ...targetArgv(target, 'bulk'),
    '--yes'
  ]
}

/** Null for a paired target: a copyable release that loses its code could reach another Orca. */
export function releaseOneArgv(target: ReleaseStuckTarget): string[] | null {
  return target.kind === 'pairing'
    ? null
    : ['orchestration', 'worker-release', '--dispatch', '<id>', ...targetArgv(target, 'other')]
}

export function workerShowArgv(target: ReleaseStuckTarget, dispatchId: string): string[] {
  return ['orchestration', 'worker-show', '--dispatch', dispatchId, ...targetArgv(target, 'other')]
}

export function requestShowArgv(target: ReleaseStuckTarget, requestId: string): string[] {
  return ['orchestration', 'request-show', '--request', requestId, ...targetArgv(target, 'other')]
}

export function renderCommandArgv(argv: string[]): string {
  return renderOrchestrationArgv(argv) ?? ''
}
