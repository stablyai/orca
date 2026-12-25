import * as C from '../../lib.mjs?second'
import { run } from '../../paired-direct.mjs'
C.wantFocus(true)
await run('windowclosed')
