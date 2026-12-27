# Second repair round: reconnect and recovery regressions

This round is limited to regressions introduced by the first repair of original items 5 and 7.

- Initial credential-read failures retry without requiring an initialized runtime cache. Retry callbacks retain a connection generation, so removal cancels them.
- Pending connections are tracked before asynchronous initialization. Disconnect/forget invalidate them immediately; credential and recovery-record deletion wait for the per-app operation queue. An obsolete connection cannot create a client or resume its socket after removal.
- Metadata changes invalidate the previous recovery record before committing authoritative credentials. If invalidation fails, the update fails without changing authorization. After a primary commit, runtime state converges before attempting auxiliary persistence. An auxiliary save failure is logged and cannot preserve the previous pairing in memory or restore its removed recovery record.
- Both outbox accounts contribute to one retry decision. An empty sibling queue cannot reset the failing queue's exponential backoff.
- Ordinary unpaired connections do not write recovery records on startup. Auxiliary record writes do not disable otherwise valid connections.

If auxiliary persistence is unavailable, primary credentials remain authoritative, but recovery across an intervening old-version metadata rewrite is unavailable until a later successful record write. This does not fall back to an old pairing. Data already consumed by an old binary, and new messages produced while running an old binary, remain outside the verified recovery contract.

`owner-dm-lifecycle.test.ts` covers initial retry, disconnect/forget interleavings, primary/cache convergence, invalidation refusal, ordinary startup and bidirectional refusal/transient backoff. The existing downgrade, reconnect and revocation tests retain pairing replacement and queue-isolation coverage. Tests use isolated credentials, SQLite and loopback fake Feishu; no live Feishu or installed Orca is used.

The independently reported pending-approval/async-answer authorization path, legacy producers during rollback, file-refusal wording and standalone test suggestions are not modified by this round. Original admission-switch and ordinary-quote protections were independently confirmed. Complete process restarts, complete old binaries, real AI execution and Windows/Linux runtime behavior are not claimed.
