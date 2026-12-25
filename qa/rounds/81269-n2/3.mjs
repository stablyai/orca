import { run } from '../../edits.mjs'
await run(['switching', true, { focus: 'on' }], ['switching', false, { focus: 'on', wtFirst: true }])
