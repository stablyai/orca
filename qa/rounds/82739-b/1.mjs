import * as q from '../../lib.mjs'
import { run } from '../../missing-workspace-texts.mjs'
q.wantFocus(true)
await run('remove:worktree')
