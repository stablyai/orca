// Why: daemons survive app updates, so wire behavior must be version-gated.
// v82 lets a daemon with chats move to any of four addresses, so several updates in a row can each leave one behind.
// v78 to v81 are those addresses, never a daemon's own version. Bump by CHATS_ASIDE_ADDRESS_COUNT + 1 to keep as many free.
// v77 lets a daemon with chats give up its address to a same-version successor (see CHATS_ASIDE_PROTOCOL_VERSIONS).
// v76 is never a daemon's own version: it is the one address v77 daemons move aside to.
// v75 moves new terminals onto a fresh daemon and detached orca-terminal-host (pty-host-v2) with Unix PTY pixel reporting.
// v74 bounds unendable detached relay work by the detached cap (`providerRelayUnendableCap`).
// v73 sends openWorkTracked on relayAttach so flagless older daemons are treated as untracked.
// v72 cancels evicted Pi extension_ui dialogs while detached and parses JSON-string roster statusText.
// v71 adds Pi extension_ui_request/extension_ui_response dialog hold/release (`providerRelayTypedDialogs`).
// v70 adds per-session relay kept state and sessionId on outstanding requests for pooled ACP servers.
// v69 adds detached Rust PTY host handover (`exportHandoverState`/`importHandoverState`/`rebindEndpoint`).
// v68 adds byte-credit flow control and attachment IDs for kept provider relays.
// v67 combines PTY idle-termination verification and color-query suppression at the PTY owner.
// v66 adds color-query suppression at the PTY owner.
// v65 adds the tool relay front, so a bot chat's tools outlive the app.
// v64 guarantees the relay keep and batched-ack capabilities, which some v63 bundles lacked.
// v63 adds the provider relay (`relaySpawn` and friends) so a chat agent can outlive the app.
// v62 asks a reattached Windows ConPTY program to redraw too, so new terminals start on that daemon.
// v61 enables image previews in the Codex shell function for new terminals.
// v60 accepts `requestRepaint`, which asks a reattached program to redraw without sending it input.
// v59 lets the signed macOS host start native provider owners whose pipes stay with the app;
// it skips v58, which ad hoc builds of an earlier host route used.
// v57 starts a session's output sequence at its first attach, so a Windows restore snapshot no longer lands 20 chars past the stream.
// v56 accepts `reportFocusLost`; v55 daemons from 1.4.251 predate it and reject the request.
// v55 observes the foreground group at the physical PTY owner.
// v54 reads the macOS process table in process instead of forking setuid ps on every poll (#31783).
// v53 rolls the daemon-side terminal fixes since v1.4.241 (foreground confirmation for chat continuation, ConPTY reflow, WSL malloc tunables) into a fresh daemon.
// v52 rolls the daemon-side terminal fixes since v1.4.240 (ConPTY, teardown, spawn pane keys) into a fresh daemon.
// v51 checks terminal identity, ownership and attachments before reserving teardown.
// v50 makes the `codex` function keep Orca's terminal identity under a filtering shell_environment_policy.
// v49 makes the `claude` function follow the selection over the user's own CLAUDE_CONFIG_DIR.
// v48 skips v47, which the 1.4.227 release (1.4.224 plus picks) took; its daemon is adopted as previous.
// v46 starts each new Linux terminal in its own systemd scope beside the daemon's.
// v45 starts new macOS tabs in the update-safe terminal host helper beside an existing daemon.
// v44 gives every pane the `claude` function that follows the selected Claude account (v42 had it,
// v43 dropped it with the revert); v41 stages long startup commands as sourced scripts; v40 rolled
// the #25130/#24636 shell-wrapper changes and the wider agent list into a fresh daemon; older owners
// stay attachable.
export const PROTOCOL_VERSION = 82
export const RUST_PTY_HANDOVER_PROTOCOL_VERSION = 75
/** How many versions below its own a daemon with chats may move to; the protocol crossing check reads this line. */
export const CHATS_ASIDE_ADDRESS_COUNT = 4
/** Addresses and hello versions of current daemons moved aside, so every scan for older daemons finds them. */
export const CHATS_ASIDE_PROTOCOL_VERSIONS: readonly number[] = Array.from(
  { length: CHATS_ASIDE_ADDRESS_COUNT },
  (_, index) => PROTOCOL_VERSION - 1 - index
)
export const IDLE_FENCED_TERMINATION_PROTOCOL_VERSION = 67
export const REPAINT_REQUEST_PROTOCOL_VERSION = 60
export const FOCUS_LOSS_REPORT_PROTOCOL_VERSION = 56
export const PTY_FOREGROUND_OBSERVATION_PROTOCOL_VERSION = 55
export const FENCED_TERMINATION_PROTOCOL_VERSION = 51
export const CLAUDE_ACCOUNT_FUNCTION_DAEMON_PROTOCOL_VERSION = 42
export const CLAUDE_ACCOUNT_FUNCTION_REVERTED_DAEMON_PROTOCOL_VERSION = 43
// v39 gives plain fish panes Orca's codex function through XDG_DATA_DIRS.
export const CODEX_FISH_SHELL_FUNCTION_DAEMON_PROTOCOL_VERSION = 39
// Why: older daemons reject `setColorQueryReplyColors` as an unknown request type.
export const COLOR_QUERY_REPLY_COLORS_DAEMON_PROTOCOL_VERSION = 38
export const CODEX_NO_DAEMON_SHELL_LAUNCH_DAEMON_PROTOCOL_VERSION = 37
export const SNAPSHOT_SERIALIZER_FIDELITY_DAEMON_PROTOCOL_VERSION = 32
export const STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION = 31
export const HISTORY_SEED_TRANSFER_PROTOCOL_VERSION = 30
export const COMPLETION_PROCESS_INSPECTION_PROTOCOL_VERSION = 27
export const PTY_FLOW_CONTROL_PROTOCOL_VERSION = 19
export const TAKE_PENDING_OUTPUT_PROTOCOL_VERSION = 13
// First version whose every build reports drainedRecords; without them a rotation keeps only live rows.
export const DRAINED_RECORDS_PROTOCOL_VERSION = 34
export const GET_FOREGROUND_PROCESS_PROTOCOL_VERSION = 11
export const GET_SNAPSHOT_PROTOCOL_VERSION = 4
// Why: `getSize` landed in v18; older daemons reject it as an unknown request type.
export const GET_SIZE_PROTOCOL_VERSION = 18
export const PTY_STARTUP_INGRESS_PROTOCOL_VERSION = 25
export const AGENT_SESSION_CLAIM_DAEMON_PROTOCOL_VERSION = 26
export const AGENT_SESSION_CREATE_OPERATION_DAEMON_PROTOCOL_VERSION = 26
export const GIT_CREDENTIAL_GUARD_HOST_PROTOCOL_VERSION = 22
export const CLEAN_DISCONNECT_PROTOCOL_VERSION = 24
// Why (#9993): a gate-managed pane's bytes never reach the renderer, so main's
// transient facts are the only thing that can retire a 2031 subscription for it.
// Daemons before this version emit '2031-subscribe' but have no unsubscribe fact
// at all, so a TUI exiting while hidden would leave the subscription registered
// forever and the next theme flip would inject CSI 997 into whatever replaced it.
// Scan authority moves to the daemon only while a session is backgrounded, so the
// gate lives on backgrounding itself (setPtyBackgrounded): a pre-v29 daemon is
// never asked to thin, and main's scanner — which emits BOTH facts — stays
// authoritative over the whole stream. Filtering the subscribe fact alone would
// not help, because the visible-era subscription is registered by main.
export const MODE_2031_UNSUBSCRIBE_FACT_PROTOCOL_VERSION = 29
/** Sessions of a daemon older than this would be lost on update; config/scripts/daemon-protocol reads the number from this line. */
export const OLDEST_ADOPTED_DAEMON_PROTOCOL_VERSION = 1
export const PREVIOUS_DAEMON_PROTOCOL_VERSIONS: readonly number[] = Array.from(
  { length: PROTOCOL_VERSION - OLDEST_ADOPTED_DAEMON_PROTOCOL_VERSION },
  (_, index) => OLDEST_ADOPTED_DAEMON_PROTOCOL_VERSION + index
)

export function supportsColorQueryReplyColors(protocolVersion: number): boolean {
  return protocolVersion >= COLOR_QUERY_REPLY_COLORS_DAEMON_PROTOCOL_VERSION
}

export function supportsPtyStartupIngress(protocolVersion: number): boolean {
  return protocolVersion >= PTY_STARTUP_INGRESS_PROTOCOL_VERSION
}

export function supportsMode2031UnsubscribeFact(protocolVersion: number): boolean {
  return protocolVersion >= MODE_2031_UNSUBSCRIBE_FACT_PROTOCOL_VERSION
}

export type DaemonRequestSupport = 'supported' | 'unsupported' | 'ask'

/** `reportFocusLost` shipped inside v55 (1.4.252) without a bump, so only a v55 daemon can tell. */
export function focusLossReportSupport(protocolVersion: number): DaemonRequestSupport {
  if (protocolVersion >= FOCUS_LOSS_REPORT_PROTOCOL_VERSION) {
    return 'supported'
  }
  return protocolVersion === FOCUS_LOSS_REPORT_PROTOCOL_VERSION - 1 ? 'ask' : 'unsupported'
}
