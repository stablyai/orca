# Autopilot in a local native chat

Open **Autopilot** above an idle structured chat in a worktree or bot workspace. Enter a self-contained task with its constraints. Review the proposed stages and first model, then choose **Run with Autopilot**. Ordinary composer sends stay manual. The panel needs a connected session and a host model listing. It does not launch a provisional chat, run on a phone or SSH host, or handle bot automation and mail.

## Choosing a model

- **Tier ceiling** limits every automatic pick, including fallback. Lite, Standard and Flagship are editable rankings. Autopilot infers starting ranks from catalog descriptions and reasoning capabilities, with Standard for unknowns. Inspect **Adjust model tiers** before starting. A rank does not guarantee a price or a particular quality.
- **Auto** favors a high tier for planning, Standard for implementation and Lite for checks or a direct response. Summary prefers the first model. A preference takes precedence within the ceiling until estimated spend reaches 70% of budget. After that, the lowest eligible tier wins. Reasoning effort is requested only when the listing supports the corresponding level.
- A short routine request takes one turn. Longer briefs and implementation keywords suggest a plan followed by implementation, optional verification and a summary. Check the preview before starting. The classifier runs locally and makes no provider request.
- Only agents in the initial pool with a usable current listing qualify. A missing choice falls back **before** sending. An ambiguous or failed dispatch stops the sequence. Check the journal and working files before starting over.

## Consent and control

Other agents are off by default. Opting in lets the listed agents operate in the same workspace under normal host permissions. The boundary is the Orca agent, which can itself route to different services. Bot Home stays on its current agent because changing agents there would change bot defaults. Use a separate bot chat for cross-agent work. A switch affects the active chat. Autopilot never saves launch preferences.

Each phase goes through normal send admission and approval. Only a successful turn belonging to the expected submission can advance. A final PLAN, CHANGES or TESTS line (up to 900 characters) supplies the next phase with a compact result. Missing, truncated or malformed results stop the sequence. These are model reports, not independent proof of correct changes. Phase instructions do not sandbox tools.

The reserved self-contained prompt prefix suppresses automatic transcript handoff, stopped history and unrelated automation results. The brief and extracted lines remain visible in the journal. Workspace instructions, tools and the agent's own existing context still apply. Do not enter secrets. Use a fresh chat to isolate unrelated earlier work.

**Take over** prevents the next phase. Use the chat's **Stop** to interrupt current work. A queued message already admitted by the host must be removed from the queue. Closing the panel or unmounting the chat loses the in-memory sequence. There is no background recovery or automatic retry.

## Budget and measurement

The limit gates the next send. It cannot interrupt provider execution or cap a bill. Each completed stage counts the larger of the latest reported response usage (including cache tokens) and an estimate from the outgoing text and visible assistant text at three UTF-8 bytes per token. Missing or late usage, tool traffic and hidden context can cause undercounting. A dash means no response accounting was available.

For a synthetic comparison, use the brief `Refactor the parser. Preserve public API.` with verification enabled. Return `keep API`, `parser.ts` and `3 passed` as the three stage results. A fixed one-turn send contains 41 user bytes. Four routed prompts contain 1,508 bytes total including instructions and handoffs (503 estimated input tokens versus 14). Routing itself adds zero model calls. The staged task adds three turns. This measures prompt overhead only. No provider cost, quality or latency improvement is established.
