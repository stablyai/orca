import * as q from '../../lib.mjs'
import { rekey } from '../../drive-repair.mjs'
await rekey(q.root, q.root)
