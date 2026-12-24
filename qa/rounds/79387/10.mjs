import * as q from '../../lib.mjs'
import { run } from '../../picker-control.mjs'
q.log('stand-in agent log\n' + q.agentLogAll().filter((l) => /T19:(4[5-9]|5\d)/.test(l)).join('\n')); q.hold('qastop'); q.hold('qarun'); q.log(q.allSnap()); q.wsl('--terminate', 'qastop')
await run()
