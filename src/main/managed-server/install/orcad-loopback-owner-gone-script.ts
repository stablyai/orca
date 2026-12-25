/**
 * Defines `look(port, connected, ownListener)` for the inline socket probe, whose `fs`, `pt`, `X`,
 * `m` and `src` (the file naming the endpoint) it uses. WSL's mirrored networking can drop a connect to a closed loopback port instead of
 * refusing it (#80537), so this reads the kernel's own tables. It returns "" (the owner is gone)
 * only when all of these hold, else the first doubt; anything missing or unreadable is a doubt:
 * - a WSL guest, not visibly in a nested PID namespace (one with its own /proc mount looks like the top);
 * - no TCP socket has the port as its local port, on any address, except in TIME_WAIT. WSL distros
 *   share one network namespace, so another distro's server shows here too;
 * - the data folder and the file naming the endpoint are on the distro's own disk;
 * - the tables show the probe's own connect or listener, so they are real and cover this network;
 * - no Orca process of this user or root is in another network namespace, whose sockets those
 *   tables leave out.
 */
const OWNER_LOOK_SCRIPT =
  'const R=(f)=>fs.readFileSync(f,"utf8"),pids=()=>fs.readdirSync("/proc").filter((d)=>/^\\d+$/.test(d));' +
  'function look(p,up,q){let no="X:processes";try{const D=(f)=>fs.statSync(f).dev,N=(d)=>fs.readlinkSync(d+"/ns/net"),e=process.env;' +
  'if(!(X("/proc/sys/fs/binfmt_misc/WSLInterop")||e.WSL_DISTRO_NAME||e.WSL_INTEROP))return no;' +
  'if(!/^NSpid:[ \\t]*\\d+[ \\t]*$/m.test(R("/proc/self/status")))return no;' +
  'no="X:network";let own=false;for(const f of ["/proc/net/tcp","/proc/net/tcp6"]){let r;try{r=R(f);}catch(x){if(f.endsWith("6")&&x.code==="ENOENT")continue;return no;}' +
  'const [h,...ls]=r.trim().split("\\n");if(!/\\blocal_address\\b.*\\bst\\b/.test(h))return no;' +
  'for(const l of ls){const c=/^\\s*\\d+: [\\dA-F]+:([\\dA-F]{4}) [\\dA-F]+:([\\dA-F]{4}) ([\\dA-F]{2}) /i.exec(l);' +
  'if(!c)return no;if(parseInt(c[1],16)===p&&c[3]!=="06"){const w=l.trim().split(/\\s+/);return "H:"+w[9]+":"+w[7];}' +
  // 08 is CLOSE_WAIT: whatever accepted the connect has closed its end.
  'if(parseInt(c[2],16)===p&&(c[3]==="02"||(up&&(c[3]==="01"||c[3]==="08")))||parseInt(c[1],16)===q&&c[3]==="0A")own=true;}}' +
  'if(D(pt.dirname(m))!==D("/"))return "D:data";if(D(src)!==D("/"))return "D:slot";if(!own)return no;' +
  // Without PID 1 in the list, /proc hides other users' processes.
  'no="X:processes";const me=N("/proc/self"),ids=pids();if(!ids.includes("1"))return no;' +
  'for(const i of ids){const d="/proc/"+i;try{const u=fs.statSync(d).uid;if(u!==0&&u!==process.getuid())continue;' +
  'try{if(N(d)===me)continue;}catch{}if(/orca/i.test(R(d+"/cmdline")))return "X:container";}catch{if(X(d))return no;}}' +
  'return "";}catch{return no;}}'

/** `gone(port)`: a timed-out connect to `port` reached nothing. */
export const LOOPBACK_OWNER_GONE_SCRIPT = `${OWNER_LOOK_SCRIPT}const gone=(p)=>look(p,false)==="",settle=(v,_c,_h,_p,_u,out)=>out(v),sock=(v)=>v;`

/**
 * For the user's "Set aside old server files" only: the same proof, also for a connect something
 * accepted without a usable answer, and a doubt that says what the user can do about it:
 * `S:<pid>` a running Orca server, `P:<port>:<here|other|either>` another program on the port,
 * `D:<data|slot>` that folder is on another disk, `X:<why>` something could not be read.
 * `settle(answer, clear, host, port, connected, out)` and `sock(answer)` replace an unclear answer.
 */
export const LEFTOVER_OWNER_SCRIPT =
  `${OWNER_LOOK_SCRIPT}const gone=()=>false;` +
  'const srv=(a)=>a.some((x,i)=>/(^|\\/)orcad(-server)?(\\.js)?$/.test(x)&&/^--(json|bind|port)$/.test(a[i+1]||""))||(/(^|\\/)orca(-ide)?$/i.test(a[0])&&/^(--)?serve$/.test(a[1]||""));' +
  // An unreadable process counts only when the socket's own user runs it.
  'function who(ino,uid){let hid=ino==="0";try{for(const i of pids()){const d="/proc/"+i;try{for(const n of fs.readdirSync(d+"/fd")){let k="";try{k=fs.readlinkSync(d+"/fd/"+n);}catch{continue;}' +
  'if(k==="socket:["+ino+"]"){if(srv(R(d+"/cmdline").split("\\0")))try{process.kill(Number(i),0);return "S:"+i;}catch{}return "here";}}}' +
  'catch{try{if(uid===undefined||fs.statSync(d).uid===Number(uid))hid=true;}catch{}}}}catch{hid=true;}return hid?"either":"other";}' +
  'function settle(v,clear,h,p,up,out){if(v!=="UNKNOWN"&&v!=="BUSY")return out(v);if(!loop(h))return out("HELD:X:unanswered");' +
  'const end=(k)=>{if(k.startsWith("H:")){const [,ino,uid]=k.split(":"),o=who(ino,uid);return out("HELD:"+(o.startsWith("S:")?o:"P:"+p+":"+o));}' +
  'if(v==="BUSY")return out("HELD:P:"+p+":either");out(k?"HELD:"+k:clear+"@"+p.toString(16).toUpperCase().padStart(4,"0"));},k=look(p,up);' +
  // A connect that was accepted, then reset, has left the tables; a listener of our own proves them instead.
  'if(!up||k!=="X:network")return end(k);const o=net.createServer();o.on("error",()=>end(k));' +
  'o.listen(0,"127.0.0.1",()=>{const q=o.address().port;end(q===p?"X:changed":look(p,up,q));});}' +
  'function sock(v){try{for(const l of R("/proc/net/unix").split("\\n")){const c=l.trim().split(/\\s+/);if(c.slice(7).join(" ")===s){const o=who(c[6]);if(o.startsWith("S:"))return "HELD:"+o;}}}catch{}' +
  'try{if(v==="BUSY"&&w)return "HELD:P:"+Number(new URL(w).port||80)+":either";}catch{}return "HELD:X:unanswered";}'

/** Splits `REFUSED@1A90` (an answer proven by the tables, with the hex port) into the answer and `orcad_dport`. */
function splitDroppedPortCommand(answer: string): string {
  return `case "$${answer}" in *@*) orcad_dport=\${${answer}#*@}; ${answer}=\${${answer}%@*} ;; esac;`
}

/** `orcad_port_still_free`: rereads the tables just before the spawn, so a server that took the port since is not missed. */
export const portStillFreeShellFunction = (procNet = '/proc/net'): string =>
  'orcad_port_still_free() { [ -n "$orcad_dport" ] || return 0; ' +
  `for orcad_tf in ${procNet}/tcp ${procNet}/tcp6; do ` +
  '[ -e "$orcad_tf" ] || { case "$orcad_tf" in *6) continue ;; esac; return 1; }; ' +
  'orcad_tt=$(cat "$orcad_tf" 2>/dev/null) || return 1; case "$orcad_tt" in *local_address*) ;; *) return 1 ;; esac; ' +
  // State 06 is TIME_WAIT.
  'printf "%s\\n" "$orcad_tt" | LC_ALL=C grep -Eiq ":$orcad_dport [0-9A-F]+:[0-9A-F]+ (0[0-57-9A-F]|[1-9A-F])"; [ "$?" -eq 1 ] || return 1; done; };'

/** Guard step after a set-aside probe: any answer that isn't proof stops here with its reason. */
function abortUnprovenSetAsideCommand(answer: string): string {
  return (
    `case "$${answer}" in HELD:D:data) printf "%s=%s\\n" ${ORCAD_LAUNCH_BLOCKED_FOLDER_KEY} "$orcad_ud" ;; ` +
    `HELD:D:slot) printf "%s=%s\\n" ${ORCAD_LAUNCH_BLOCKED_FOLDER_KEY} "$orcad_sd" ;; esac; ` +
    `case "$${answer}" in HELD:*) orcad_guard_abort "$${answer}" ;; BUSY | UNKNOWN | OTHER) orcad_guard_abort HELD:X:unanswered ;; esac;`
  )
}

/** Line before a guard refusal naming the folder it is about. */
export const ORCAD_LAUNCH_BLOCKED_FOLDER_KEY = 'ORCAD_LAUNCH_BLOCKED_FOLDER'

/** Runs the guard's data-root probe into `answer`; a set-aside fingerprints the files it reads first. */
export function runOwnerProbeCommand(answer: string, setAside = false): string {
  const run = `${answer}=$(orcad_ns_probe_fn); ${splitDroppedPortCommand(answer)}`
  return setAside
    ? `orcad_sa_was=$(orcad_sa_sig); ${run} ${abortUnprovenSetAsideCommand(answer)}`
    : run
}

/** The last WSL steps before the launch writes anything: the port is still free, then the files move. */
export const settleLeftoversCommand = (setAside: boolean): string =>
  `{ orcad_port_still_free || orcad_guard_abort U:UNKNOWN; } &&${setAside ? ' orcad_set_aside &&' : ''}`

/**
 * `orcad_sa_sig` fingerprints the files the proof was read from; `orcad_set_aside` renames the
 * endpoint files to one fixed name each, which nothing reads and the next set-aside replaces.
 */
export const setAsideLeftoversShellFunctions = (): string =>
  'orcad_sa_was=; orcad_sa_sig() { cat "$orcad_meta_file" "$orcad_inst_lock" "$orcad_rfile" 2>/dev/null | cksum; }; ' +
  'orcad_set_aside() { [ -n "$orcad_sa_was" ] || return 0; [ "$(orcad_sa_sig)" = "$orcad_sa_was" ] || orcad_guard_abort HELD:X:changed; ' +
  'orcad_sa_r=; if [ -s "$orcad_rfile" ]; then command mv -f "$orcad_rfile" "$orcad_rfile.set-aside" || orcad_guard_abort HELD:X:move; orcad_sa_r=1; fi; ' +
  'if [ -s "$orcad_meta_file" ]; then command mv -f "$orcad_meta_file" "$orcad_meta_file.set-aside" || { [ -z "$orcad_sa_r" ] || command mv -f "$orcad_rfile.set-aside" "$orcad_rfile"; orcad_guard_abort HELD:X:move; }; fi; };'
