import type { SshConnection } from '../connection/ssh-connection'

// A jump host that refuses every new login, with a master that already logged in. A pipe, when made, holds that step.
export const FAKE_SSH = `#!/bin/sh
echo "$*" >> "$0.log"
case " $* " in
  *" -G "*) echo 'hostname host'; echo 'controlpath /tmp/user%master' ;;
  *" ORCA-SYSTEM-SSH-OK "*)
    if [ -p "$0.probe" ]; then
      echo "$$" > "$0.running"
      exec cat "$0.probe"
    fi
    if [ -f "$0.denied" ]; then echo 'Permission denied (publickey).' >&2; exit 255; fi
    echo 'ORCA-SYSTEM-SSH-OK' ;;
  *" -W localhost:8000 "*)
    if [ -f "$0.early" ]; then exit 1; fi
    if [ -f "$0.quiet" ]; then
      case " $* " in
        *" LogLevel=DEBUG2 "*) cat "$0.quiet" >&2 ;;
      esac
      exec cat >/dev/null
    fi
    if [ -f "$0.failure" ]; then cat "$0.failure" >&2; exit 255; fi
    echo 'requested destination' ;;
  *" -O check "*)
    if [ -p "$0.probe" ]; then
      echo "$$" > "$0.running"
      exec cat "$0.probe"
    fi
    if [ -f "$0.gone" ]; then exit 1; fi
    if [ -f "$0.replaced" ]; then echo 'Master running (pid=1)' >&2
    else echo "Master running (pid=${process.pid})" >&2; fi ;;
  *" -O forward "*)
    if [ -f "$0.reconnects" ]; then : > "$0.replaced"; fi
    if [ -p "$0.join" ]; then echo asked > "$0.join"; read -r _ < "$0.join"; fi ;;
  *" -O "*) ;;
  *)
    if [ -f "$0.failure" ]; then cat "$0.failure" >&2
    else echo 'dev@jump: Permission denied (keyboard-interactive).' >&2; fi
    if [ -p "$0.login" ]; then read -r _ < "$0.login"; fi
    echo 'Connection closed by UNKNOWN port 65535' >&2
    exit 255 ;;
esac
`

export function fakeForwardConnection(sshPath: string): SshConnection {
  const stub: Pick<
    SshConnection,
    | 'getTarget'
    | 'getSystemSshBuildArgsOptions'
    | 'sharedLoginSocketPath'
    | 'getConnectGeneration'
    | 'getClient'
    | 'usesSystemSshTransport'
  > = {
    getConnectGeneration: () => 1,
    getClient: () => null,
    usesSystemSshTransport: () => true,
    getTarget: () => ({ id: 'host', label: 'host', host: 'host', port: 22, username: 'dev' }),
    sharedLoginSocketPath: () => null,
    getSystemSshBuildArgsOptions: () => ({
      sshPath,
      resolvedConfig: {
        hostname: 'host',
        port: 22,
        identityFile: [],
        identitiesOnly: false,
        forwardAgent: false,
        proxyUseFdpass: false,
        controlMaster: 'auto',
        controlPath: '/tmp/user%master',
        controlPersist: 'no'
      }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub has every SshConnection method start() calls
  return stub as SshConnection
}
