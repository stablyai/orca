import type { AcpDialectNotification } from './acp-dialect'

export const DSH_WORK_METHOD = 'dsh/session/work'

type DshWork = Pick<
  Extract<AcpDialectNotification, { disposition: 'map' }>,
  'backgroundTasks' | 'child' | 'threadGoal' | 'workflow'
>

/** What Orca read in DeepSeek Harness's own session log; its ACP server never sends any of it. */
export class DshWorkReport {
  constructor(readonly work: DshWork) {}
}

export function dshWorkNotification(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  return method === DSH_WORK_METHOD && params instanceof DshWorkReport
    ? { disposition: 'map', opensWakeTurn: false, ...params.work }
    : undefined
}
