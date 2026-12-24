/**
 * Defines `gone(port, source)` for the inline socket probe, whose `fs`, `pt`, `X` and `m` it uses.
 * WSL's mirrored networking can drop a connect to a closed loopback port instead of refusing it
 * (#80537), so after a timeout this reads the kernel's own tables. True only when all of these hold;
 * anything missing or unreadable means "can't tell":
 * - a WSL guest, not visibly in a nested PID namespace (one with its own /proc mount looks like the top);
 * - the data folder and the file naming the endpoint are on the distro's own disk;
 * - no TCP socket has the port as its local port, on any address, except in TIME_WAIT. WSL distros
 *   share one network namespace, so another distro's server shows here too;
 * - the tables show the probe's own pending connect, so they are real and cover this network;
 * - no Orca process of this user or root is in another network namespace, whose sockets those
 *   tables leave out.
 */
export const LOOPBACK_OWNER_GONE_SCRIPT =
  'function gone(p,src){try{const R=(f)=>fs.readFileSync(f,"utf8"),D=(f)=>fs.statSync(f).dev,N=(d)=>fs.readlinkSync(d+"/ns/net"),e=process.env;' +
  'if(!(X("/proc/sys/fs/binfmt_misc/WSLInterop")||e.WSL_DISTRO_NAME||e.WSL_INTEROP))return false;' +
  'if(!/^NSpid:[ \\t]*\\d+[ \\t]*$/m.test(R("/proc/self/status")))return false;' +
  'if(D(pt.dirname(m))!==D("/")||D(src)!==D("/"))return false;' +
  'let own=false;for(const f of ["/proc/net/tcp","/proc/net/tcp6"]){let r;try{r=R(f);}catch(x){if(f.endsWith("6")&&x.code==="ENOENT")continue;return false;}' +
  'const [h,...ls]=r.trim().split("\\n");if(!/\\blocal_address\\b.*\\bst\\b/.test(h))return false;' +
  'for(const l of ls){const c=/^\\s*\\d+: [\\dA-F]+:([\\dA-F]{4}) [\\dA-F]+:([\\dA-F]{4}) ([\\dA-F]{2}) /i.exec(l);' +
  'if(!c||(parseInt(c[1],16)===p&&c[3]!=="06"))return false;if(parseInt(c[2],16)===p&&c[3]==="02")own=true;}}if(!own)return false;' +
  // Without PID 1 in the list, /proc hides other users' processes.
  'const me=N("/proc/self"),ids=fs.readdirSync("/proc").filter((d)=>/^\\d+$/.test(d));if(!ids.includes("1"))return false;' +
  'for(const i of ids){const d="/proc/"+i;try{const u=fs.statSync(d).uid;if(u!==0&&u!==process.getuid())continue;' +
  'try{if(N(d)===me)continue;}catch{}if(/orca/i.test(R(d+"/cmdline")))return false;}catch{if(X(d))return false;}}' +
  'return true;}catch{return false;}}'

/** Splits `REFUSED@1A90` (an answer proven by the tables, with the hex port) into the answer and `orcad_dport`. */
export function splitDroppedPortCommand(answer: string): string {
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
