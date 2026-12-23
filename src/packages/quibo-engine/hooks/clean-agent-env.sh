# Sourced by the agent's own shell after its profile, and again before each of its Bash commands.
# Never prints a value. The same names are in src/broker/credential-names.ts and in the .ps1.
#
# Kept, each for one reason:
#   ORCA_AGENT_HOOK_TOKEN        reports what the agent is doing to Quibo
#   ORCA_PANE_KEY                says which pane it is
#   CLAUDE_CODE_MESSAGING_TOKEN  messages between Claude sessions
#   QUIBO_SESSION_TOKEN          asks Quibo for operations inside this session's own scope

# By full path: a profile can replace any plain name with a function. No awk means no start.
__quibo_names() {
  for __quibo_awk in /usr/bin/awk /run/current-system/sw/bin/awk; do
    "$__quibo_awk" 'BEGIN {
    keep["ORCA_AGENT_HOOK_TOKEN"]; keep["ORCA_PANE_KEY"]
    keep["CLAUDE_CODE_MESSAGING_TOKEN"]; keep["QUIBO_SESSION_TOKEN"]
    for (name in ENVIRON) {
      upper = toupper(name)
      if (!(name in keep) && upper ~ /(_TOKEN|_KEY|_SECRET)$|PASSWORD/) print name
    }
    print "."
  }' </dev/null 2>/dev/null && \return 0
  done
  \return 1
}

__quibo_clean() {
  __quibo_list=$(__quibo_names) || return 1
  while IFS= \read -r __quibo_name; do
    case $__quibo_name in
      . | '' | *[!A-Za-z0-9_]* | [0-9]*) ;;
      # Tried apart first: a read-only name ends a POSIX shell that unsets it.
      *) (\unset "$__quibo_name") 2>/dev/null && \unset "$__quibo_name" ;;
    esac
  done <<__QUIBO_END
$__quibo_list
__QUIBO_END
  \unset SSH_AUTH_SOCK SSH_AGENT_PID
  case $(__quibo_names) in
    .) \return 0 ;;
    *) \return 1 ;;
  esac
}

if __quibo_clean; then
  \unset -f __quibo_names __quibo_clean
  \unset __quibo_list __quibo_name
  if [ -n "${QUIBO_CLEAN_HOOKS:-}" ]; then
    \export CLAUDE_ENV_FILE="$QUIBO_CLEAN_HOOKS/clean-agent-env.sh"
    \export GH_CONFIG_DIR="$QUIBO_CLEAN_HOOKS/no-gh-login"
    # Not a credential: without a value gh would look in the keychain.
    \export GH_TOKEN=quibo-has-the-credential
    # An empty helper drops the ones before it, such as the keychain's.
    \export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=
    \export GIT_TERMINAL_PROMPT=0
    \export GIT_SSH_COMMAND='ssh -F /dev/null -o IdentityAgent=none -o IdentitiesOnly=yes -o IdentityFile=/dev/null -o BatchMode=yes'
    case ":$PATH:" in
      ":$QUIBO_CLEAN_HOOKS/agent-bin:"*) ;;
      *) \export PATH="$QUIBO_CLEAN_HOOKS/agent-bin:$PATH" ;;
    esac
  fi
  \true
else
  \echo 'Quibo could not take every credential out of this shell, so it stops here. These are left:' >&2
  __quibo_names | \command -p sed '/^\.$/d; s/^/  /' >&2
  \false
fi
