# NVIDIA OpenShell over SSH

Load this when the environment is an [NVIDIA OpenShell](https://github.com/ai-openshell/openshell)
sandbox. Each workspace gets its own policy-enforced sandbox from the user's OpenShell gateway, and
Orca reaches it over SSH through `openshell ssh-proxy`. The emitted result is the SSH shape in
`references/ssh-host.md`; `create` runs no `orca serve`. Verified against OpenShell 0.1.9.

Orca also has a built-in OpenShell environment that needs no recipe: Settings → Experimental →
NVIDIA OpenShell, then pick "NVIDIA OpenShell sandbox" under Run on. It also lists the rules
OpenShell drafts for blocked connections, as toasts and under Access requests in that section, with
Approve and Reject. Suggest it first; write this recipe only when the user needs custom lifecycle
steps.

## What the sandbox gives you, and what it does not

- `openshell sandbox ssh-config <name>` prints a `Host` block whose `ProxyCommand` reaches the
  sandbox through the gateway's mTLS channel. That `ProxyCommand` is the target's `proxyCommand`;
  never also set `jumpHost`.
- Sandbox names are capped at 19 characters. Derive a short stable name from
  `ORCA_VM_INSTANCE_ID`, never from the workspace name.
- The home directory is `/sandbox`, which holds Orca's `~/.orca-remote` server. SFTP writes under
  `/sandbox` only, not `/tmp`.
- The default image has no Node.js, npm, git, or curl. Orca's SSH setup needs Node.js 18+ and npm on
  the remote, and the repo import needs git, so use an image that has them (below).
- The default policy denies all egress. Cloning on the sandbox fails, so `create` ships the repo as a
  git bundle with `openshell sandbox upload`. Grant git hosts, package registries, and the agent's
  API endpoints through a policy file (`ORCA_OPENSHELL_POLICY`) or by approving the sandbox's
  pending rules with `openshell rule get <name> --status pending`. Do not widen the policy beyond
  what the user asks for.
- Agent credentials belong in OpenShell providers (`openshell provider create`), attached with
  `--provider`, never in the image or the recipe. Credentials stay out of the sandbox filesystem.
- The default policy also denies PTY devices, so Orca's server fails with `forkpty(3) failed`. Always
  create the sandbox with a policy that allows read-write `/dev/pts` and `/dev/ptmx` (below).
- There is no pause, so omit `suspend` and `resume`; sleeping a workspace keeps the sandbox running.

## Prerequisites

Verify with the user; do not install or log in for them.

- `openshell` on the desktop's `PATH` and `openshell status` reporting `Connected`. The
  lifecycle scripts run on the desktop, so they need macOS, Linux, or WSL 2.
- A gateway: the default local one, or a remote one picked with `openshell gateway select` or the
  `OPENSHELL_GATEWAY` variable. `ssh-config` embeds the gateway name in the `ProxyCommand`, so the
  connection follows whichever gateway created the sandbox.
- Node.js and git on the desktop; the scripts use them to hash names, bundle the repo, and print
  JSON.

## Image

Use `docker.io/library/node:22-bookworm` unless the user needs more: it already has Node.js, npm and
git, and declares no `USER`, so OpenShell runs it as uid 1000. A remote gateway must be able to pull
it.

For extra tools such as an agent CLI, build on top of it with the same engine as a local gateway
(`podman build -t localhost/...` for Podman, `docker build` for Docker), keeping a non-root `USER`.
For a remote gateway, push the image to a registry that gateway can pull from. A slimmer base needs
git added:

```dockerfile
FROM docker.io/library/node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates bash procps openssh-client \
 && rm -rf /var/lib/apt/lists/*
USER 1000:1000
```

Install the agent CLI in the same image if it should run inside the sandbox; its login comes from
an OpenShell provider, not a baked-in home.

## Policy (`scripts/orca-vm/openshell-policy.yaml`)

OpenShell 0.1.9's default policy plus the PTY devices Orca's terminals need, and one network rule
that names no binary and so allows nothing. A policy with zero network rules runs the sandbox
offline; with at least one, blocked connections become pending rules the user can review with
`openshell rule get <name> --status pending`. Add real network rules only for what the user asks
for.

```yaml
version: 1
filesystem_policy:
  include_workdir: true
  read_only:
    - /bin
    - /usr
    - /lib
    - /proc
    - /dev/urandom
    - /etc
    - /var/log
  read_write:
    - /tmp
    - /dev/null
    - /dev/pts
    - /dev/ptmx
landlock:
  compatibility: best_effort
network_policies:
  orca_egress_review:
    endpoints:
      - host: egress-review.invalid
        port: 443
    binaries: []
```

## Host keys

System `ssh` dials a `proxyCommand` target and checks the desktop's `known_hosts`. Every sandbox has
a fresh host key. `create` records it for the sandbox's `Host` alias by connecting once through the
gateway-authenticated proxy with `StrictHostKeyChecking=accept-new` into a temporary file, then
appending that entry; `destroy` removes it with `ssh-keygen -R`. Never write
`StrictHostKeyChecking no` into the user's `~/.ssh/config`.

## Create (`scripts/orca-vm/openshell-create.sh`)

```bash
#!/usr/bin/env bash
# Creates one OpenShell sandbox per Orca workspace and prints the SSH connection Orca dials.
# stdout is reserved for the final JSON; everything else goes to stderr.
set -euo pipefail

image="${ORCA_OPENSHELL_IMAGE:-docker.io/library/node:22-bookworm}"
policy="${ORCA_OPENSHELL_POLICY:-./scripts/orca-vm/openshell-policy.yaml}"
providers="${ORCA_OPENSHELL_PROVIDERS:-}"
repo_path="${ORCA_REPO_PATH:?ORCA_REPO_PATH is not set}"
instance="${ORCA_VM_INSTANCE_ID:?ORCA_VM_INSTANCE_ID is not set}"

command -v openshell >/dev/null || { echo "openshell CLI not found on PATH" >&2; exit 1; }

# Sandbox names cap at 19 characters, so derive a stable short name from the instance id.
name="orca-$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(process.argv[1]).digest("hex").slice(0,12))' "$instance")"
state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/orca-openshell"

# Pin every call to one gateway and record it, so destroy targets the gateway that owns the sandbox
# even if the user selects another one in between. A retry of the same instance keeps the gateway
# its first attempt saved, where that attempt's sandbox may already exist.
gateway="$(cat "$state_dir/$name" 2>/dev/null || true)"
gateway="${gateway:-${OPENSHELL_GATEWAY:-$(openshell status 2>/dev/null | awk '$1=="Gateway:"{print $2; exit}')}}"
[ -n "$gateway" ] || { echo "No OpenShell gateway; run 'openshell status'" >&2; exit 1; }
export OPENSHELL_GATEWAY="$gateway"
openshell status | grep -q 'Status: Connected' ||
  { echo "OpenShell gateway $gateway is not connected; run 'openshell status'" >&2; exit 1; }

# Saved before the sandbox exists: if create dies before printing its result, destroy still finds the
# gateway that owns the sandbox.
mkdir -p "$state_dir"
printf '%s\n' "$gateway" > "$state_dir/$name"
work="$(mktemp -d)"
cleanup_on_error() {
  echo "create failed; deleting sandbox $name" >&2
  openshell sandbox delete "$name" >&2 || true
}
trap 'rm -rf "$work"' EXIT

# Idempotent per instance: a retried create reuses the sandbox it already made.
if ! openshell sandbox get "$name" >/dev/null 2>&1; then
  create_args=(sandbox create --name "$name" --from "$image" --detach --no-tty)
  [ -n "$policy" ] && create_args+=(--policy "$policy")
  for p in $providers; do create_args+=(--provider "$p"); done
  trap 'cleanup_on_error; rm -rf "$work"' ERR
  openshell "${create_args[@]}" </dev/null >&2
fi
trap 'cleanup_on_error; rm -rf "$work"' ERR

# The default policy blocks egress, so ship the repo as a git bundle instead of cloning.
repo_name="$(basename "$repo_path")"
project_root="/sandbox/$repo_name"
git -C "$repo_path" bundle create "$work/repo.bundle" --all >&2
openshell sandbox upload "$name" "$work/repo.bundle" /sandbox/.orca-bundle >&2
# Agents in the sandbox can read its git config, so tokens and passwords in a URL stay on this computer.
remote_url() {
  git -C "$repo_path" remote get-url "$1" 2>/dev/null |
    sed -E 's,^(https?://)[^/?#]*@,\1,; s,^((ssh|git\+ssh|ssh\+git)://[^/?#:@]*):[^/?#]*@,\1@,' || true
}
origin_url="$(remote_url origin)"
# In a fork, Orca matches the project by `upstream`, so the checkout needs it too.
upstream_url="$(remote_url upstream)"
head_ref="$(git -C "$repo_path" symbolic-ref --quiet --short HEAD 2>/dev/null || git -C "$repo_path" rev-parse HEAD)"

ssh_config="$(openshell sandbox ssh-config "$name")"
alias="$(printf '%s\n' "$ssh_config" | awk '$1=="Host"{print $2; exit}')"
user="$(printf '%s\n' "$ssh_config" | awk '$1=="User"{print $2; exit}')"
proxy="$(printf '%s\n' "$ssh_config" | sed -n 's/^[[:space:]]*ProxyCommand[[:space:]]*//p' | head -1)"
# An explicit exit skips the ERR trap, so delete the sandbox here; the saved gateway stays for destroy.
[ -n "$alias" ] && [ -n "$proxy" ] ||
  { echo "Could not parse 'openshell sandbox ssh-config $name'" >&2; cleanup_on_error; exit 1; }

# The proxy is authenticated to the gateway over mTLS, so trust the key it routes to and
# record it for this sandbox's alias; destroy removes the entry.
ssh_opts=(-o BatchMode=yes -o "ProxyCommand=$proxy" -o StrictHostKeyChecking=accept-new
  -o "UserKnownHostsFile=$work/known_hosts" -o LogLevel=ERROR)
remote_setup='set -euo pipefail
bundle=$(ls /sandbox/.orca-bundle/*.bundle 2>/dev/null | head -1 || true)
[ -f "$bundle" ] || bundle=/sandbox/.orca-bundle
git init -q "$project_root"
cd "$project_root"
git fetch -q --update-head-ok "$bundle" "+refs/*:refs/*"
add_remote() { [ -z "$2" ] || git remote add "$1" "$2" 2>/dev/null || git remote set-url "$1" "$2"; }
add_remote origin "$origin_url"
add_remote upstream "$upstream_url"
git checkout -q -f "$head_ref"
rm -rf /sandbox/.orca-bundle'
ssh "${ssh_opts[@]}" "$user@$alias" "$(printf 'project_root=%q origin_url=%q upstream_url=%q head_ref=%q bash -c %q' \
  "$project_root" "$origin_url" "$upstream_url" "$head_ref" "$remote_setup")" >&2

mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh"
known_hosts="$HOME/.ssh/known_hosts"
ssh-keygen -R "$alias" >/dev/null 2>&1 || true
# Keep the new entry on its own line even if the file lacks a final newline.
[ ! -s "$known_hosts" ] || [ -z "$(tail -c1 "$known_hosts")" ] || printf '\n' >> "$known_hosts"
cat "$work/known_hosts" >> "$known_hosts"
trap - ERR

node -e 'const [name,alias,user,proxy,root,gateway]=process.argv.slice(1);
  console.log(JSON.stringify({ schemaVersion:1,
    connection:{ type:"ssh", projectRoot:root,
      target:{ label:`OpenShell ${name}`, host:alias, port:22, username:user, proxyCommand:proxy } },
    userData:{ provider:"openshell", resourceId:name, sshAlias:alias, gateway } }))' \
  "$name" "$alias" "$user" "$proxy" "$project_root" "$gateway"
```

`git bundle --all` copies every ref, including `origin/*`, so Orca finds the base branch without
network access. On a very large repo, bundle only the refs the workspace needs.

## Destroy (`scripts/orca-vm/openshell-destroy.sh`)

```bash
#!/usr/bin/env bash
# Deletes the workspace's OpenShell sandbox and its known_hosts entry. Reads Orca's payload on stdin.
set -euo pipefail
payload="$(cat)"
IFS='|' read -r name alias gateway < <(node -e '
  const d = JSON.parse(process.argv[1]); const u = d.recipeResult?.userData ?? {};
  let name = u.resourceId ?? "";
  // A create that never returned a result still has an instance id; rebuild the name from it.
  if (!name && d.instanceId) name = "orca-" + require("crypto").createHash("sha256").update(d.instanceId).digest("hex").slice(0, 12);
  process.stdout.write(`${name}|${u.sshAlias ?? ""}|${u.gateway ?? ""}\n`)' "$payload")
[ -n "$name" ] || { echo "No sandbox name or instance id in lifecycle payload" >&2; exit 1; }
# The gateway that created the sandbox owns it, whichever one is selected now. Without a result,
# use the one create saved before making the sandbox.
state_file="${XDG_STATE_HOME:-$HOME/.local/state}/orca-openshell/$name"
[ -n "$gateway" ] || [ ! -f "$state_file" ] || gateway="$(cat "$state_file")"
[ -z "$gateway" ] || export OPENSHELL_GATEWAY="$gateway"
# `delete` exits 0 when the sandbox is already gone and non-zero when the gateway cannot be reached;
# set -e turns that into a failed destroy, so Orca keeps the runtime and can retry.
openshell sandbox delete "$name" >&2
rm -f "$state_file"
[ -z "$alias" ] || ssh-keygen -R "$alias" >/dev/null 2>&1 || true
```

## Recipe

```yaml
environmentRecipes:
  - id: openshell
    name: OpenShell (custom recipe)
    description: One policy-enforced OpenShell sandbox per workspace, reached over SSH.
    create: ./scripts/orca-vm/openshell-create.sh
    destroy: ./scripts/orca-vm/openshell-destroy.sh
    timeoutSeconds:
      create: 900
      destroy: 120
```

The scripts read `ORCA_OPENSHELL_IMAGE`, `ORCA_OPENSHELL_POLICY`, and `ORCA_OPENSHELL_PROVIDERS`
(space-separated provider names). If the recipe sets `passEnv`, include `'ORCA_OPENSHELL_*'` and
`'OPENSHELL_*'` so the gateway selection and these settings reach the scripts.

## Validation

Run the doctor, then `--provision`; it creates a sandbox, validates the result, and deletes it.
`--provision` leaves nothing to connect to, so smoke-test a live sandbox separately: run `create` by
hand from the repo root, dial the target it prints the way Orca does (host-key checking on), then
destroy it with the payload Orca would send:

```bash
export ORCA_REPO_PATH="$PWD" ORCA_VM_INSTANCE_ID="smoke-$(date +%s)"
result="$(./scripts/orca-vm/openshell-create.sh)"
field() { node -e 'let v=JSON.parse(process.argv[1]);for(const k of process.argv[2].split("."))v=v[k];process.stdout.write(String(v))' "$result" "$1"; }
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -T \
  -o "ProxyCommand=$(field connection.target.proxyCommand)" \
  "$(field connection.target.username)@$(field connection.target.host)" \
  "cd $(printf %q "$(field connection.projectRoot)") && git log --oneline -1 && node --version && npm --version"
printf '{"schemaVersion":1,"mode":"destroy","recipeId":"openshell","instanceId":"%s","recipeResult":%s}\n' \
  "$ORCA_VM_INSTANCE_ID" "$result" | ./scripts/orca-vm/openshell-destroy.sh
```

- `openshell sandbox list` shows no leftover `orca-*` sandbox after destroy.
- `ssh-keygen -F "$(field userData.sshAlias)"` finds the entry after create and nothing after destroy.
- `ConfigurationInvalid` while provisioning means the image or policy was rejected; read
  `openshell sandbox get <name>` conditions before changing the scripts.
- A `short-name did not resolve` error means `--from` needs a fully qualified image reference.
