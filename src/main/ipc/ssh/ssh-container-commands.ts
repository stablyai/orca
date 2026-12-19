import type {
  SshContainerSummary,
  SshContainerRequest
} from '../../../shared/remote-runtime/ssh/ssh-container-types'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'

const fullId = /^[a-f0-9]{64}$/

export function parseSshContainerList(
  output: string,
  runtime: SshContainerSummary['runtime']
): SshContainerSummary[] {
  const rows: SshContainerSummary[] = []
  for (const line of output.split(/\r?\n/)) {
    const [id, name, image, status] = line.split('\t')
    if (id && fullId.test(id) && name && image && status) {
      rows.push({ runtime, id, name, image, status })
    }
  }
  return rows
}

export function containerExec(
  request: SshContainerRequest,
  script: string,
  ...args: string[]
): string {
  const { runtime, id, user, path } = request
  if (
    (runtime !== 'docker' && runtime !== 'podman') ||
    typeof id !== 'string' ||
    !fullId.test(id) ||
    typeof user !== 'string' ||
    (user && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(user)) ||
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    /[\0\r\n]/.test(path) ||
    path.length > 4096
  ) {
    throw new Error('Invalid container, user or absolute directory.')
  }
  return [
    runtime,
    'exec',
    '-i',
    ...(user ? ['--user', user] : []),
    '--workdir',
    path,
    id,
    'sh',
    '-c',
    script,
    'orca',
    ...args
  ]
    .map(quotePosixShell)
    .join(' ')
}

export const startContainerServer = `
set -eu
umask 077
export ORCA_BACKGROUND_LAUNCH=1
export ORCA_INSTANCE_ID="orca-container-$1"
export ORCA_USER_DATA_PATH="$HOME/.orca-containers/$1"
mkdir -p "$ORCA_USER_DATA_PATH"
command -v node >/dev/null || command -v python3 >/dev/null || exit 41
cli="$ORCA_USER_DATA_PATH/server/bin/orca-ide"
if [ ! -x "$cli" ]; then
  if command -v orca-ide >/dev/null; then cli=orca-ide
  elif [ -x /opt/orca-server/bin/orca-ide ]; then cli=/opt/orca-server/bin/orca-ide
  else
    [ "$2" = yes ] || exit 42
    case "$(uname -m)" in x86_64) arch=x64;; aarch64|arm64) arch=arm64;; *) exit 43;; esac
    set +e
    (
      set -e
      cd "$ORCA_USER_DATA_PATH"
      tmp=$(mktemp -d "$ORCA_USER_DATA_PATH/install.XXXXXXXX")
      trap 'rm -rf "$tmp"' EXIT
      cd "$tmp"
      base="https://github.com/stablyai/orca/releases/download/v$3"
      file="orca-server-linux-$arch.tar.gz"
      status=$(curl -sSL --max-time 20 -w '%{http_code}' "$base/orca-server-sha256sums.txt" -o sums)
      if [ "$status" = 404 ]; then
        base=https://github.com/stablyai/orca/releases/latest/download
        curl -fsSL --max-time 20 "$base/orca-server-sha256sums.txt" -o sums
      else
        test "$status" = 200
      fi
      curl -fsSL --max-time 600 "$base/$file" -o "$file"
      awk -v f="$file" '$2 == f { print $1 "  " f }' sums | sha256sum -c - >/dev/null
      mkdir server
      tar -xzf "$file" -C server --strip-components=1
      test -x server/bin/orca-ide
      mv -T server ../server
    )
    [ "$?" = 0 ] || exit 44
    set -e
  fi
fi
if [ -e .git ]; then echo git; else echo folder; fi
"$cli" pair --address 127.0.0.1 --json 2>/dev/null ||
  exec "$cli" serve --bind 127.0.0.1 --port 6768 --pairing-address 127.0.0.1 --project-root "$PWD" --recipe-json
`

export const proxyContainerServer = `
if command -v node >/dev/null; then
  exec node -e 'const s=require("net").connect(6768,"127.0.0.1");process.stdin.pipe(s).pipe(process.stdout);s.on("close",()=>process.exit())'
fi
exec python3 -c 'import os,select,socket,sys
s=socket.create_connection(("127.0.0.1",6768))
while True:
 for fd in select.select([0,s],[],[])[0]:
  data=os.read(0,65536) if fd==0 else s.recv(65536)
  if not data: sys.exit()
  if fd==0: s.sendall(data)
  else: sys.stdout.buffer.write(data); sys.stdout.buffer.flush()'
`
