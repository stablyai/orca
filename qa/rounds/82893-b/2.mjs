import * as q from '../../lib.mjs'
import { run } from '../../stayed-tabs.mjs'
q.wantFocus(true)
await run('login','chats')
