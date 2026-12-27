// node build.mjs <orca clone> <out dir>: driver.cjs (Windows side) and entry.cjs (the Node task for the distro)
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
const R=resolve(process.argv[2]), D=resolve(process.argv[3]), H=import.meta.dirname
const { build } = createRequire(join(R,'package.json'))('esbuild')
const stub={name:'stub',setup(b){
 b.onLoad({filter:/linux-server-selection\.ts$/},()=>({contents:"export const guestHelpersSelection=()=>'on',guestHelpersFileSelection=()=>'on',linuxServerSelection=()=>'off',linuxServerTerminalSelection=()=>'off',startLinuxServerSelection=()=>{}",loader:'ts'}))
 b.onLoad({filter:/guest-program-delivery\.ts$/},()=>({contents:"export const findGuestHelpers=async()=>({appVersion:'1',packedBytes:1,unpackedBytes:1,unpackedSha256:process.env.F41_SHA256,path:''});export const downloadGuestHelpers=async()=>{},removeGuestHelpers=async()=>{},removeUnwantedGuestHelpers=()=>{}",loader:'ts'}))
 b.onLoad({filter:/guest-program-telemetry\.ts$/},()=>({contents:"export const trackGuestHelperOnce=()=>{}",loader:'ts'}))
 // a failed task stays on Node for its host, so each run counts as a host of its own
 b.onLoad({filter:/wsl-guest-program-host\.ts$/},(a)=>{const t=readFileSync(a.path,'utf8'),k='key: `wsl:${distro.toLowerCase()}`';if(!t.includes(k))throw new Error('no key');return{contents:t.replace(k,'key: `wsl:${distro.toLowerCase()}:${Math.random()}`'),loader:'ts'}})
 b.onResolve({filter:/^@repo\//},(a)=>({path:join(R,a.path.slice(6)+'.ts')}))
}}
const common={bundle:true,conditions:['orca-source'],platform:'node',format:'cjs',minify:true,absWorkingDir:R,tsconfig:R+'/tsconfig.json',external:['electron','*.node'],logLevel:'error',define:{'import.meta.url':'__u'},banner:{js:"const __u=require('url').pathToFileURL(__filename).href;"}}
await build({...common,entryPoints:[join(H,'driver.ts')],outfile:D+'/driver.cjs',plugins:[stub]})
await build({...common,entryPoints:[R+'/src/main/opencode/text-tasks/wsl/opencode-wsl-text-task-entry.ts'],outfile:D+'/entry.cjs'})
