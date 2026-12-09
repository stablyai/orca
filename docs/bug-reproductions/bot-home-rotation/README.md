# Automatic Home Chat rotation

This implements item 1 of [#60580](https://github.com/stablyai/orca/issues/60580), independently of the partial usage report in #61389. It does not implement a budget or model routing.

## Policy contract

The host persists `homeRotation: { setting, since }` on the bot through the existing bot store. Missing or malformed settings are off. Only the owner may update them; clearing the policy removes it. Enabling requires at least one trigger:

- `dailyAt`: `HH:mm` in the execution host's local timezone, using the existing automation calendar and DST rules.
- `afterTurns`: completed turns in the current Home session, using the journal's maintained turn count.
- `contextTokens`: the provider's latest known main-thread context input, including input cache. Unknown or percentage-only context does not satisfy a token threshold. Output tokens are not added to context input.

Triggers are alternatives. A daily occurrence must be newer than both the Home's durable creation time and the saved policy's activation time. Sleeping through several days owes one replacement, not a replay of every missed day. A manual replacement satisfies old daily slots too. No independent rotation ledger or timer is needed for those decisions.

The optional `saveOpenItems` setting requests a bounded checkpoint of outstanding items before replacement. It is off by default. Existing memory, items, chat history and the existing Home handover remain the source of truth; a checkpoint is not a model-generated summary of the full transcript.
