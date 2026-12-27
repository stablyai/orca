// The Worker under test in slots-workerd.ts: the real one, with its metrics and every start of a
// splice object printed to the dev log (local dev has no metrics binding).
import worker, { HostRelay as RealHost, SpliceRelay as RealSplice, UserHosts } from '../src/index'
import type { Env } from '../src/env'

const printed = (env: Env): Env => ({
  ...env,
  METRICS: {
    writeDataPoint: (point) =>
      console.log(`METRIC ${JSON.stringify([point?.blobs, point?.doubles])}`)
  }
})

export { UserHosts }
export class HostRelay extends RealHost {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, printed(env))
  }
}
export class SpliceRelay extends RealSplice {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, printed(env))
    console.log(`SPLICE_START ${ctx.id.toString()}`)
  }
}
export default worker
