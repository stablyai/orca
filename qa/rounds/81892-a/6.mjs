import * as q from '../../lib.mjs'
import { run } from '../../moved-automation.mjs'
q.log('server of the case before ended: ' + q.wsl('-d', 'qarun', '-u', 'root', '--', 'pkill', '-f', '[o]rcad')); await run(1, 'live')
