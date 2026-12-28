# Confirming an ambiguous owner pairing

An old-format paired connection can be either a first upgrade or a connection whose routing recovery data was lost. Those states cannot always be distinguished. Orca keeps owner-DM authority paused until the trusted desktop owner explicitly confirms recovery in **Bot → Feishu/Lark connection → Owner DM conversation**.

The recovery panel requires its consent checkbox and **Confirm and restore Independent**. Phone clients, agents, plugins and shared viewers cannot use this operation. Confirmation checks the current bot, installation, paired owner and recovery state again at the credential write boundary. A stale challenge or concurrent replacement is refused.

Confirmation creates a fresh pairing generation and persists **Independent**. It never restores Home or a selected conversation. Held owner-routing replies, including owner-container rows in the legacy account, are retired instead of replayed. Other ordinary-account member/group rows are not cleared. Existing local chats and desktop history remain. After confirmation, a new ordinary owner DM uses the real independent conversation and receives its own reply; service reconstruction retains that choice. Normal three-mode selection becomes available again afterward.

![Recovery before consent](recovery-confirmation-light.png)

![Recovery after checking consent](recovery-confirmation-checked-dark.png)

Both images are headless component fixtures with invented names and credentials; no real pairing was changed. The UI has English and Chinese strings. Tests cover a never-configured legacy profile, a lost-selection profile, a forged/stale challenge, concurrent installation replacement and bot changes after asynchronous retirement, no automatic owner grant, independent session/reply reuse after service reconstruction, and refusal of non-owner RPC callers.

The separate queue-cleanup change permits unbound account disposal only inside the existing credential-ownership lock. Replacement installations and Bots retain their rows. The separate old-card change validates the captured owner pairing only when publishing an already-successful answer's result; it neither changes nor repeats the local approval or asynchronous-answer mutation.

These regressions use synthetic stores and loopback Feishu. They do not certify real Feishu, a complete installed-app restart, Windows/Linux runtime behavior or translated AI relay. Shared-profile rollback with an old binary remains unsafe as documented in `FOLLOWUP_REPAIRS.md`.
