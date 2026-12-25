import { cases, running, stopped } from '../../add-on-host.mjs'
await cases(['distro running', () => running('r1', 'w2')], ['distro stopped, and a failed add', () => stopped('s1', 'w3')])
