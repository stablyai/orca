# Context pressure in a Bot’s Home Chat

This host option is off by default. It evaluates a successful turn when the owner’s Home Chat becomes idle. It leaves the provider’s own compaction settings, existing idle compaction, other people’s Home Chats, side chats, groups and workers alone.

## Try it without changing chat history

1. On the host running the Bot, find its ID with `orca bot list --json`. For a remote host, configure that host. Phone and desktop clients need no configuration.
2. Provide `TYPESAFE_API_KEY` through your trusted host environment. Set `ORCA_BOT_CONTEXT_POLICIES` to a JSON object keyed by Bot ID. Replace the example ID below. Use a non-sensitive description of the workflow.
3. Restart the host. After a qualifying turn, look for `[bot-context]` in host output. Check the Bot ID, pressure, mode and recommendation against the actual work before enabling actions.

```json
{
  "example-bot-id": {
    "mode": "observe",
    "workflow": "Independent resource probes. Each probe writes its results to durable storage.",
    "threshold": 70,
    "step": 10,
    "limitTokens": 250000,
    "includeReply": false,
    "statelessAutomationIds": []
  }
}
```

Each Bot can use different settings. Remove its entry and restart to disable the policy. Invalid configuration disables all entries.

| Mode      | Effect                                                          |
| --------- | --------------------------------------------------------------- |
| `observe` | Log keep, compact or clear. No commands.                        |
| `compact` | Allow native `/compact` when supported. Never clear.            |
| `auto`    | Also allow native `/clear` on explicitly listed stateless runs. |

Both percentages must be integers from 1 to 100. The defaults check at 70%, then once per new 10 percentage point band. Pressure uses the latest request divided by the smallest of the reported window, the provider’s reported auto-compaction point and the optional `limitTokens`. For example, 175,000 tokens crosses 70% with a 250,000 cap even on a 475,000 window. Set the cap when the provider omits its automatic threshold. A percentage alone cannot be converted against a token cap. Missing usage skips evaluation. The host remembers bands in memory and resets them below threshold.

## Protect ongoing work

Use `statelessAutomationIds` only for independent recurring probes that already persist **all** needed state elsewhere. Copy their IDs from `orca automations list --json`. Clear affects the entire active Home context and hides earlier messages from the current view. The policy creates no handoff. Removing the setting cannot undo a clear.

Clear requires a quiet scheduled completion, no personal input recorded in this journal epoch, an allowed automation and strong evidence of independence and clutter with low dependency and continuity scores. Use compact mode for mixed work. Active goals, pending prompts, queued submissions and changed chat state veto the operation. Native command checks still apply. The policy keeps context on uncertain results or a failed request.

## Data and cost

Even observation uses a potentially billable [TypeSafe System One](https://api.typesafe.ai/docs) request. Jev receives the workflow description, rounded pressure and flags for quiet completion, personal input, scheduling and declared independence. By default no chat text, IDs, names or tool output are sent. Enabling `includeReply` also sends up to 800 characters of the most recent assistant preview after credential and path redaction. Redaction can miss private information. Only enable this on a trusted host where those replies may be shared. Keep credentials out of Bot files and prompts.
