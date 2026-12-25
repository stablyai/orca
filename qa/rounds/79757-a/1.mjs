import { cases, removal } from '../../add-on-host.mjs'
await cases(['Remove from this computer', () => removal('v1', 'w1')])
