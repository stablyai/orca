import { run } from '../../host-id.mjs'
await run(['reglist', 'fail'], ['reglist', 'hang'])
