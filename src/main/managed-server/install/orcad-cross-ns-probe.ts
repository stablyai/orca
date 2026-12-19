import { createHash } from 'node:crypto'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import {
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_READINESS_FILENAME, ORCAD_READINESS_MAX_BYTES } from './orcad-remote-host-support'
import { posixSlotLaunchGuardCommands } from './orcad-remote-pid-marker'
import { selectOrcadSlotRuntimeCommand } from './orcad-remote-runtime'

const GUARD_SHARED_SHELL_NAMES = new Set(
  (
    'orcad_pid orcad_ldir orcad_llock orcad_login_umask orcad_lboot orcad_lmid orcad_data_boot ' +
    'orcad_dbt orcad_pbt orcad_dbb orcad_flk orcad_fin_boot orcad_inst_lock orcad_meta_file orcad_rfile ' +
    'orcad_lock_claim orcad_guard_abort orcad_wstep orcad_ticket orcad_spid orcad_alive orcad_args ' +
    'orcad_matches_slot orcad_runtime orcad_runtime_flags orcad_wait_exec ' +
    'orcad_sd orcad_ud orcad_pick_rt orcad_legacy_rt'
  ).split(' ')
)

/** Shortens guard-internal `orcad_*` shell identifiers at emit time so WSL launches stay well within Windows command budgets. */
export function compactPosixGuardShell(parts: readonly string[]): string {
  const map = new Map<string, string>()
  let idx = 0
  return parts.join(' ').replace(/(?<![/.])\borcad_[a-z0-9_]+\b/gu, (name) => {
    if (GUARD_SHARED_SHELL_NAMES.has(name)) {
      return name
    }
    const existing = map.get(name)
    if (existing) {
      return existing
    }
    const short = `_o${idx++}`
    map.set(name, short)
    return short
  })
}

const CROSS_NS_HELLO =
  '{"type":"e2ee_hello","v":2,"clientPublicKeyB64":"CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","clientNonceB64":"AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=","capabilities":{"framing":[2],"payloadKinds":["text","binary"]},"context":{"protocol":"orca-mobile-e2ee","initiator":"mobile","responder":"desktop","transport":"direct"}}'

export const CROSS_NS_NODE_SOCKET_PROBE =
  '(()=>{const fs=require("node:fs"),net=require("node:net"),pt=require("node:path"),[m,l,rf]=process.argv.slice(-3),' +
  'E=(v)=>{console.log(v);process.exit(0)},X=(p)=>fs.existsSync(p);' +
  'let s="",w="",kp="",ws="",np=false;try{if(fs.statSync(m).size<=65536){const d=JSON.parse(fs.readFileSync(m,"utf8"));' +
  'const ts=Array.isArray(d.transports)?d.transports:(d.transport?[d.transport]:[]);' +
  'const u=ts.find((t)=>t&&t.kind==="unix"&&typeof t.endpoint==="string");s=u?u.endpoint:"";' +
  'const wt=ts.find((t)=>t&&t.kind==="websocket"&&typeof t.endpoint==="string");w=wt?wt.endpoint:"";' +
  'np=ts.some((t)=>t&&t.kind==="named-pipe");if(w)ws=m;}}catch{}' +
  `try{const kf=pt.join(pt.dirname(m),${JSON.stringify(E2EE_KEYPAIR_FILENAME)});if(fs.statSync(kf).size<=65536){const k=JSON.parse(fs.readFileSync(kf,"utf8"));if(typeof k.publicKeyB64==="string")kp=k.publicKeyB64;}}catch{}` +
  `if(!s&&!w&&!X(l)&&rf){try{const st=fs.statSync(rf);if(st.size>0&&st.size<=${ORCAD_READINESS_MAX_BYTES}){for(const ln of fs.readFileSync(rf,"utf8").split(/\\r?\\n/)){if(ln.includes("orca_server_ready")){const j=JSON.parse(ln);if(typeof j.boundEndpoint==="string"){w=j.boundEndpoint;ws=rf;break;}}}}}catch{}}` +
  `const hp=Buffer.from(${JSON.stringify(CROSS_NS_HELLO)}),wf=Buffer.concat([Buffer.from([0x81,0xfe,hp.length>>8,hp.length&255,0,0,0,0]),hp]);` +
  'const lp=(h)=>h==="::1"||h==="0.0.0.0"||h==="::"||/^127\\.\\d+\\.\\d+\\.\\d+$|^::ffff:(?:0:0|7f[0-9a-f]{2}:[0-9a-f]{1,4})$/i.test(h);' +
  'const wr=()=>{if(!(X("/proc/sys/fs/binfmt_misc/WSLInterop")||process.env.WSL_DISTRO_NAME||process.env.WSL_INTEROP))return false;try{if(!/^NSpid:[ \\t]+[0-9]+[ \\t]*$/m.test(fs.readFileSync("/proc/self/status","utf8")))return false;const rd=fs.statSync("/").dev;if(fs.statSync(pt.dirname(m)).dev!==rd)return false;if(ws&&fs.statSync(ws).dev!==rd)return false;return true;}catch{return false;}};' +
  'const nl=(p)=>{if(!Number.isInteger(p)||p<1||p>65535)return false;for(let j=0;j<2;j++){let r;try{r=fs.readFileSync(j?"/proc/net/tcp6":"/proc/net/tcp","utf8");}catch(e){if(j&&e&&e.code==="ENOENT")continue;return false;}const ls=r.split(/\\r?\\n/).filter((x)=>x.trim());if(!ls[0]||!/\\blocal_address\\b.*\\bst\\b/.test(ls[0]))return false;for(let i=1;i<ls.length;i++){const c=ls[i].trim().split(/\\s+/);if(c.length<4||!/^[0-9a-f]+:[0-9a-f]{4}$/i.test(c[1])||!/^[0-9a-f]{2}$/i.test(c[3]))return false;if(c[3].toUpperCase()==="0A"&&parseInt(c[1].slice(-4),16)===p)return false;}}return true;};' +
  'function tcp(er){try{const u=new URL(w);if(u.protocol!=="ws:")return false;' +
  'const h=u.hostname.replace(/^\\[|\\]$/g,""),p=Number(u.port||80);let buf=Buffer.alloc(0),sent=false,fin=false,cn=false;' +
  'const done=(v)=>{if(!fin){fin=true;clearTimeout(tm);t.destroy();E(v);}};' +
  'const fb=()=>!cn&&!np&&lp(h)&&wr()&&nl(p)?(er==="CLEAN"&&X(m)?"REFUSED":er):"UNKNOWN";' +
  'const to=()=>done(fb());' +
  'const t=net.createConnection({host:h,port:p});const tm=setTimeout(to,1000);t.setTimeout(1000);' +
  't.on("connect",()=>{cn=true;t.write(`GET / HTTP/1.1\\r\\nHost: ${u.host}\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n`);});' +
  't.on("data",(ch)=>{buf=Buffer.concat([buf,ch]);if(buf.length>8192)return done("UNKNOWN");' +
  'if(buf.length>=5&&!buf.subarray(0,5).toString("latin1").startsWith("HTTP/"))return done(er);' +
  'const i=buf.indexOf("\\r\\n\\r\\n");if(i<0)return;' +
  'const st=buf.subarray(0,i).toString("latin1");if(!/^HTTP\\/1\\.1 101\\b/i.test(st))return done(/^HTTP\\/1\\.[01] (?:[23]\\d\\d|40[1345])\\b/i.test(st)?er:"UNKNOWN");' +
  'if(!sent){sent=true;t.write(wf);}' +
  'const b=buf.subarray(i+4);if(b.length<2)return;' +
  'let ln=b[1]&127,o=2;if(ln===126){if(b.length<4)return;ln=(b[2]<<8)|b[3];o=4;}else if(ln===127)return done("UNKNOWN");' +
  'if(b.length<o+ln)return;const f=b.subarray(o,o+ln).toString("utf8");' +
  'if((b[0]&15)===8)return done(f.includes("Invalid e2ee_hello")?"BUSY":"UNKNOWN");' +
  'try{const j=JSON.parse(f);done(j&&j.type==="e2ee_ready"?(!kp||j.desktopPublicKeyB64===kp?"BUSY":typeof j.desktopPublicKeyB64==="string"?er:"UNKNOWN"):"UNKNOWN");}catch{done("UNKNOWN");}});' +
  't.on("end",()=>done("UNKNOWN"));t.on("close",()=>done("UNKNOWN"));t.on("timeout",to);' +
  't.on("error",(te)=>done(te&&te.code==="ECONNREFUSED"?er:te&&te.code==="ETIMEDOUT"?fb():"UNKNOWN"));return true;}catch{return false;}}' +
  'if(!s){if(w&&tcp(X(l)?"MISSING_SOCK":"CLEAN"))return;E(X(l)||X(m)?"BAD_META":"CLEAN");}' +
  'const c=net.createConnection(s);c.setTimeout(1000);' +
  'c.on("connect",()=>{c.destroy();E("BUSY");});c.on("timeout",()=>{c.destroy();E("UNKNOWN");});' +
  'c.on("error",(e)=>{if(e&&e.code==="ECONNREFUSED"){if(w&&tcp("REFUSED"))return;E("REFUSED");}' +
  'if(e&&e.code==="ENOENT"){const er=X(l)?"MISSING_SOCK":"CLEAN";if(w&&tcp(er))return;E(er);}E("UNKNOWN");});})();'

/** Probes the shared Unix/WebSocket runtime across PID namespaces: prints REFUSED, MISSING_SOCK, CLEAN, BAD_META, BUSY, or UNKNOWN. */
export function posixCrossNamespaceDeadProbeCommand(
  host: RemoteHostPlatform,
  userDataDir: string,
  remoteInstallDir: string,
  legacyNodePath = '',
  options: { useSlotRuntimeFn?: string; useDataDirVar?: string; useReadinessVar?: string } = {}
): string {
  const metaPath = options.useDataDirVar
    ? `"$${options.useDataDirVar}/${PRIMARY_RUNTIME_METADATA_FILE}"`
    : quotePosixShell(joinRemotePath(host, userDataDir, PRIMARY_RUNTIME_METADATA_FILE))
  const lockPath = options.useDataDirVar
    ? `"$${options.useDataDirVar}/${ORCAD_LOCK_FILE_NAME}"`
    : quotePosixShell(joinRemotePath(host, userDataDir, ORCAD_LOCK_FILE_NAME))
  const readinessPath = options.useReadinessVar ? `"$${options.useReadinessVar}"` : '""'
  const nodeProbe = quotePosixShell(CROSS_NS_NODE_SOCKET_PROBE)
  const selectRt =
    options.useSlotRuntimeFn ??
    selectOrcadSlotRuntimeCommand(host, remoteInstallDir, legacyNodePath)
  const slotProbe =
    `{ unset BUN_OPTIONS BUN_BE_BUN; ${selectRt} && ` +
    'if [ -f "$(dirname "$orcad_runtime")/.aot" ] && [ "$(cat "$(dirname "$orcad_runtime")/.aot" 2>/dev/null)" = "1" ]; then ' +
    'orcad_np_a=$("$orcad_runtime" --orca-internal-child cross-ns-socket-probe "$orcad_np_m" "$orcad_np_l" "$orcad_np_r") && ' +
    'case "$orcad_np_a" in "" | *UNKNOWN*) false ;; *) printf "%s\\n" "$orcad_np_a" ;; esac || ' +
    '{ orcad_np_f="${orcad_llock:-$(dirname "$orcad_np_m")/.orcad-probe}.p.$$.cjs"; trap \'rm -f "$orcad_np_f" 2>/dev/null\' EXIT; printf "%s" "$orcad_np_js" > "$orcad_np_f" 2>/dev/null && ' +
    '"$orcad_runtime" --orca-internal-child run-script "$orcad_np_f" "$orcad_np_m" "$orcad_np_l" "$orcad_np_r"; }; ' +
    'else BUN_BE_BUN=1 "$orcad_runtime" -e "$orcad_np_js" "$orcad_np_m" "$orcad_np_l" "$orcad_np_r"; fi; }'
  return (
    `orcad_np_m=${metaPath}; orcad_np_l=${lockPath}; orcad_np_r=${readinessPath}; ` +
    'if [ ! -e "$orcad_np_l" ] && [ ! -e "$orcad_np_m" ] && { [ -z "$orcad_np_r" ] || [ ! -s "$orcad_np_r" ]; }; then echo CLEAN; ' +
    `else orcad_np_js=${nodeProbe}; orcad_np_res=; ` +
    `orcad_np_res=$( ( ${slotProbe} ) 2>/dev/null ) || orcad_np_res=; ` +
    'if [ -z "$orcad_np_res" ] && command -v node >/dev/null 2>&1; then orcad_np_res=$(node -e "$orcad_np_js" "$orcad_np_m" "$orcad_np_l" "$orcad_np_r" 2>/dev/null) || orcad_np_res=; fi; ' +
    'echo "${orcad_np_res:-UNKNOWN}"; fi'
  )
}

/** Builds the compacted slot launch guard bound to `$orcad_sd`, `$orcad_ud`, `$orcad_pid`, and `orcad_pick_rt`. */
export function buildCompactSlotLaunchGuard(
  host: RemoteHostPlatform,
  spec: { remoteInstallDir: string; userDataDir: string; nodePath: string }
): string {
  const slotBootTag = createHash('sha256').update(spec.remoteInstallDir).digest('hex').slice(0, 16)
  const compacted = compactPosixGuardShell(
    posixSlotLaunchGuardCommands({
      host,
      lockPath: '"$orcad_sd/.orcad-launch.lock"',
      pidFile: '"$orcad_pid"',
      readinessFile: `"$orcad_sd/${ORCAD_READINESS_FILENAME}"`,
      slotBootTag,
      crossNsProbe: posixCrossNamespaceDeadProbeCommand(
        host,
        spec.userDataDir,
        spec.remoteInstallDir,
        spec.nodePath,
        {
          useSlotRuntimeFn: 'orcad_pick_rt',
          useDataDirVar: 'orcad_ud',
          useReadinessVar: 'orcad_rfile'
        }
      ),
      launcher: `"$orcad_sd/${ORCAD_LAUNCHER_FILENAME}"`,
      server: `"$orcad_sd/${ORCAD_SERVER_ENTRY_FILENAME}"`,
      standalone: `"$orcad_sd/${ORCAD_STANDALONE_POSIX_EXECUTABLE}"`
    })
  )
  return `orcad_legacy_rt=${quotePosixShell(spec.nodePath)}; ${compacted}`
}
