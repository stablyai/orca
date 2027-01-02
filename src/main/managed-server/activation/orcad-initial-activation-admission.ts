/** Before first activation, rule out hand-started orcad/headless owners of the data root. Live, unreadable or unexpected PID records defer to avoid concurrent owners. */
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { ORCAD_LOCK_FRESH_MS } from '../../orcad/instance-lock/orcad-lock-clone-machine'
import { PRIMARY_RUNTIME_METADATA_FILE } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { selectOrcadSlotRuntimeCommand } from '../install/orcad-remote-runtime'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { orcadWindowsSlotOpCommand } from '../install/orcad-remote-windows-node'

const OWNER_RECORD_MAX_BYTES = 64 * 1024
const LINUX_MACHINE_ID_PATH = '/etc/machine-id'
const LINUX_BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id'

export type OrcadInitialActivationAdmission =
  | { decision: 'proceed' }
  | { decision: 'defer'; code: string; reason: string; livePid?: string; liveStartedAt?: string }

/** Builds the POSIX probe script; paths are injectable for unit testing on non-Linux hosts. */
export function buildPosixOwnerAdmissionProbeScript(
  paths: { machineIdPath?: string; bootIdPath?: string } = {}
): string {
  const machineIdPath = JSON.stringify(paths.machineIdPath ?? LINUX_MACHINE_ID_PATH)
  const bootIdPath = JSON.stringify(paths.bootIdPath ?? LINUX_BOOT_ID_PATH)
  return [
    'const fs=require("node:fs");',
    `const limit=${OWNER_RECORD_MAX_BYTES};`,
    'const owners=JSON.parse(process.argv[1]??"[]");',
    'const invalid=(owner)=>`UNVERIFIABLE ${owner.name}`;',
    `const readHostMachineId=()=>{try{const v=fs.readFileSync(${machineIdPath},"utf8").trim();return /^[a-f0-9]{32}$/.test(v)&&!/^0+$/.test(v)?v:null;}catch{return null;}};`,
    `const readHostBootId=()=>{try{return fs.readFileSync(${bootIdPath},"utf8").trim()||null;}catch{return null;}};`,
    'const hostMachineId=readHostMachineId();',
    'const hostBootId=readHostBootId();',
    // The same check as `orcadLockPidWasReused`; any doubt reads as "the owner lives".
    'const pidWasReused=(pid,record,refreshedAt)=>{try{',
    'if(typeof record.linuxStartTicks!=="string"||!/^\\d+$/.test(record.linuxStartTicks)||typeof record.startedAtMs!=="number"||typeof record.acquiredAt!=="string"||fs.readlinkSync("/proc/self/ns/pid")!==`pid:${record.linuxPidNs}`)return false;',
    'let timeNs=null;try{timeNs=fs.readlinkSync("/proc/self/ns/time");}catch(error){if(error?.code!=="ENOENT")return false;}',
    'if(timeNs!==null&&fs.readlinkSync(`/proc/${pid}/ns/time`)!==timeNs)return false;',
    'const stat=fs.readFileSync(`/proc/${pid}/stat`,"utf8");',
    'const ticks=stat.slice(stat.lastIndexOf(")")+1).trim().split(/\\s+/)[19];',
    'const bootAt=Number(/^btime (\\d+)$/m.exec(fs.readFileSync("/proc/stat","utf8"))[1])*1000;',
    'const startedAt=(value)=>bootAt+Number(value)*10;',
    'const seenAt=Math.max(refreshedAt,Date.parse(record.acquiredAt));',
    // Equal unless the clock was set since, and then the lock's age means nothing.
    'return /^\\d+$/.test(ticks)&&ticks!==record.linuxStartTicks&&Math.abs(startedAt(record.linuxStartTicks)-record.startedAtMs)<=1500&&',
    `startedAt(ticks)>seenAt+1500&&Date.now()-seenAt>${ORCAD_LOCK_FRESH_MS};`,
    '}catch{return false;}};',
    'let gone=null;',
    'function probe(owner){let fd;',
    'try{const noFollow=fs.constants.O_NOFOLLOW;',
    'if(typeof noFollow!=="number")return invalid(owner);',
    'fd=fs.openSync(owner.path,fs.constants.O_RDONLY|noFollow);',
    'const before=fs.fstatSync(fd);',
    'if(!before.isFile()||before.size>limit)return invalid(owner);',
    'const buffer=Buffer.alloc(limit+1);let bytes=0;',
    'while(bytes<buffer.length){const count=fs.readSync(fd,buffer,bytes,buffer.length-bytes,bytes);',
    'if(count===0)break;bytes+=count;}',
    'const after=fs.fstatSync(fd);',
    'if(bytes>limit||bytes!==after.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs)',
    'return invalid(owner);',
    'const record=JSON.parse(buffer.subarray(0,bytes).toString("utf8"));',
    'const pid=record?.pid;',
    'if(!Number.isSafeInteger(pid)||pid<=0)return invalid(owner);',
    'const recMachine=typeof record?.machineIdentity==="string"&&record.machineIdentity?record.machineIdentity:null;',
    'if(recMachine&&hostMachineId){',
    'if(recMachine!==hostMachineId)return invalid(owner);',
    'if(typeof record?.bootId==="string"&&record.bootId&&hostBootId&&hostBootId!==record.bootId)return null;',
    'if(hostBootId&&record?.bootId===hostBootId&&pidWasReused(pid,record,after.mtimeMs)){gone=record;return null;}',
    '}',
    // The runtime file of the same dead server holds no start time of its own.
    'if(gone?.pid===pid&&pidWasReused(pid,gone,after.mtimeMs))return null;',
    'const rawStart=typeof record?.acquiredAt==="string"&&record.acquiredAt?record.acquiredAt:(typeof record?.startedAt==="string"?record.startedAt:"");',
    'const startToken=rawStart&&!/\\s/.test(rawStart)?` ${rawStart}`:"";',
    'try{process.kill(pid,0);return `LIVE ${owner.name} ${pid}${startToken}`;}',
    'catch(error){if(error?.code==="ESRCH")return null;',
    'if(error?.code==="EPERM")return `LIVE ${owner.name} ${pid}${startToken}`;',
    'return invalid(owner);}}',
    'catch(error){return error?.code==="ENOENT"?null:invalid(owner);}',
    'finally{if(fd!==undefined){try{fs.closeSync(fd);}catch{}}}}',
    'for(const owner of owners){const result=probe(owner);',
    'if(result){console.log(result);process.exit(0);}}console.log("CLEAR");'
  ].join('')
}

/** Use the candidate's runtime so the host need not supply Node. */
export function initialOrcadActivationAdmissionCommand(
  host: RemoteHostPlatform,
  userDataDir: string,
  remoteInstallDir: string,
  legacyNodePath: string
): string {
  if (isWindowsRemoteHost(host)) {
    // Windows has no O_NOFOLLOW; the host script refuses links by lstat instead.
    return orcadWindowsSlotOpCommand(host, remoteInstallDir, 'owner-admission', [userDataDir])
  }
  const owners = [ORCAD_LOCK_FILE_NAME, PRIMARY_RUNTIME_METADATA_FILE].map((name) => ({
    name,
    path: joinRemotePath(host, userDataDir, name)
  }))
  const script = buildPosixOwnerAdmissionProbeScript()
  // The subshell turns the selector's `exit 78` into silence, which parses as unverifiable.
  // AOT standalone Bun slots dispatch internally; legacy non-AOT Bun slots use BUN_BE_BUN=1 (ignored by Node).
  const ownersArg = quotePosixShell(JSON.stringify(owners))
  return (
    `(cd ${quotePosixShell(remoteInstallDir)} >/dev/null 2>&1 || exit 1; unset BUN_OPTIONS BUN_BE_BUN; ` +
    `${selectOrcadSlotRuntimeCommand(host, remoteInstallDir, legacyNodePath)}; ` +
    `if [ -f "$(dirname "$orcad_runtime")/.aot" ] && [ "$(cat "$(dirname "$orcad_runtime")/.aot" 2>/dev/null)" = "1" ]; then "$orcad_runtime" --orca-internal-child owner-admission ${ownersArg}; ` +
    `else BUN_BE_BUN=1 "$orcad_runtime" -e ${quotePosixShell(script)} ${ownersArg}; fi)`
  )
}

export function parseInitialOrcadActivationAdmission(
  output: string
): OrcadInitialActivationAdmission {
  const result = output.trim().split(/\r?\n/u).pop()?.trim() ?? ''
  if (result === 'CLEAR') {
    return { decision: 'proceed' }
  }
  const live = /^LIVE ([^ ]+) ([1-9][0-9]*)(?: ([^ ]+))?$/u.exec(result)
  if (live) {
    return {
      decision: 'defer',
      code: 'orcad_initial_runtime_live',
      livePid: live[2],
      ...(live[3] ? { liveStartedAt: live[3] } : {}),
      reason:
        `An unmanaged runtime owner is still live according to ${live[1]} (pid ${live[2]}). ` +
        'Stop that Orca runtime before converting this data root to Orca’s server on the host.'
    }
  }
  const record = /^UNVERIFIABLE ([^ ]+)$/u.exec(result)?.[1] ?? 'owner record'
  return {
    decision: 'defer',
    code: 'orcad_initial_runtime_unverifiable',
    reason:
      `The host could not safely interpret ${record}, so it cannot prove the shared data root ` +
      'is quiescent. Preserve the file, verify its owner on the host, and retry after the owner exits.'
  }
}
