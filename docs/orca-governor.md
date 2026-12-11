# orca-governor

Orca is the office and calendar that runs your agents. [orca-governor](https://github.com/jhrlovexh-del/orca-governor) is an optional checklist beside it, so those agents do not waste calls, guess facts, or overwrite each other.

Orca already runs the work. This companion decides four things Orca leaves open: which roles are worth calling, which sources can support a claim, whether an independent review passes, and whether one proposal may be saved.

Version 0.1.0 is a Python 3.10+ library. It uses only the Python standard library. It does not ship inside the Orca app, and this repository's runtime is unchanged.

The full rules, the skill contracts, and the decision code live in the companion repository. This page tells Orca reviewers where the line is, and how to opt in.

## The four checks

1. **Don't wake up every agent** (`budgeted-router`). Call only the few roles you actually need, set a clear limit, and write down why the rest were skipped.
2. **Check facts before quoting them** (`evidence-gate`). Tag each source `VERIFIED`, `UNVERIFIED`, `STALE`, or `REJECTED` before anyone quotes it.
3. **Review before saving** (`assurance-arbiter` and `proposal_gate`). Proposing a change is separate from saving it. An independent check returns `PASS`, `WARNING`, or `BLOCK`. A `BLOCK` always stops the save, and a version check stops two writers from overwriting each other. At most one new version is saved.
4. **Summarize only what passed** (`brief-synth`). The recap uses only the approved facts from that saved version. No last-minute guessing, and no quiet change of plan.

A host such as Orca supplies the task, the clock, the saved document, and any live agents. The library returns decisions and the next document. It does not do the host's jobs.

## Why it stays outside Orca

Orca answers host questions: which worktree, which agent, when to run, how messages travel, and where a result is stored. Those stay here.

Putting these four checks inside the scheduler would mix "how work runs" with "whether this particular claim is good enough to save." Keeping them in a small outside library means you turn them on only for tasks that need them. Orca's scheduler stays the same.

## Who does what

| Orca | orca-governor |
| --- | --- |
| Runs, tasks, and watching workers | Nothing. It does not start agents. |
| Git worktrees and workspace layout | Nothing. It does not touch a checkout. |
| Scheduling, cron, locks, and storage when several writers share it | Nothing. Callers pass `as_of` and `committed_at`. |
| Messages and delivery | Nothing. A finished recap is data. The host delivers it. |
| Running processes | Nothing. A selected role is a request, not a started process. |
| — | Call only the roles you need, under a limit (`max_fan_out`, `max_cost`) |
| — | Source labels (`VERIFIED`, `UNVERIFIED`, `STALE`, `REJECTED`) |
| — | An independent check (`PASS`, `WARNING`, `BLOCK`) |
| — | One save step, and at most one new version |
| — | A short recap from the approved facts of that version |

The library does not read the clock, take a lock, send a message, fetch a URL, or import Orca. Orca does not import the library. You connect them in one of two ways: a host calls the library, or an agent loads the companion skills next to Orca's own skills.

## The checklist, in order

```text
budgeted-router -> evidence-gate -> assurance-arbiter -> proposal_gate -> brief-synth
```

1. **budgeted-router** picks the smallest useful set of roles. Every skipped role has a reason. A request to contact every role is refused. `selection_mode` stays `minimum_set`.
2. **evidence-gate** labels each source. An abstract is not a full text. A score is kept for the record and cannot override a hard rule.
3. **assurance-arbiter** returns `PASS`, `WARNING`, or `BLOCK`. One role's `PASS` does not cancel another role's `BLOCK`. Saying "I saw the warning" cannot publish a `BLOCK`.
4. **proposal_gate** is the only step that saves. It saves when `base_state_version` matches, the change is new, and the review allows it. The version goes up by one, and a receipt is stored. Sending the same proposal again returns that same receipt.
5. **brief-synth** writes a short recap from the approved facts of that same version, using verified claims only, under a length cap. Text that is too long is refused as a whole. If the save was refused, the brief stays `NOT_RUN`.

A `WARNING` can update facts when the caller acknowledges it and the commit policy allows a warning save. The recap still waits for `PASS` and `VERIFIED` claims.

## Skills and code

The files agents read are `skills/*/SKILL.md` in the companion repo. The matching Python modules are the rules those files describe. The skills do not import the package.

| Skill | Module | What you get back |
| --- | --- | --- |
| [`budgeted-router`](https://github.com/jhrlovexh-del/orca-governor/blob/main/skills/budgeted-router/SKILL.md) | `router` | Selected roles, skipped roles, and why each one was skipped |
| [`evidence-gate`](https://github.com/jhrlovexh-del/orca-governor/blob/main/skills/evidence-gate/SKILL.md) | `triage` | `VERIFIED` / `UNVERIFIED` / `STALE` / `REJECTED`, plus a record of the check |
| [`assurance-arbiter`](https://github.com/jhrlovexh-del/orca-governor/blob/main/skills/assurance-arbiter/SKILL.md) | `arbiter` | `PASS` / `WARNING` / `BLOCK`, and the merged writes a save may publish |
| — | `proposal_gate` | A new state version and a receipt, or a refusal. There is no fifth skill. The arbiter skill states the save rules; this module does the save. |
| [`brief-synth`](https://github.com/jhrlovexh-del/orca-governor/blob/main/skills/brief-synth/SKILL.md) | `brief` | A short recap under a length cap, or a refusal |

Shared records live in `models`. `pipeline` runs one JSON case through the stages. The CLI commands are `route`, `triage`, `gate`, `pipeline`, and `demo`.

Routing defaults are `max_fan_out` 3 and `max_cost` 3. Profiles are `fast_path` (no roles), `single`, `cross_domain` (two roles), and `complex` (three or more). Evidence defaults refuse `secondary` and `unknown` as verified sources (`minimum_source_quality` 11). Freshness windows default to volatile 7, policy 30, reviewed 180, and evergreen 365 days. Callers can replace those defaults on each call.

A governed document has `schema_version` 1, an integer `state_version`, a `facts` object, and a list of receipts. `schema_version` 1 is the only readable schema.

Full stage rules: [docs/architecture.md](https://github.com/jhrlovexh-del/orca-governor/blob/main/docs/architecture.md).

## Use it next to Orca

Keep using Orca for worktrees, scheduling, messages, and running agents. Add the companion only where a task needs the four checks above.

### Skills

Install the four contracts the same way as other agent skills, from the companion repository:

```bash
npx skills add https://github.com/jhrlovexh-del/orca-governor --skill budgeted-router
npx skills add https://github.com/jhrlovexh-del/orca-governor --skill evidence-gate
npx skills add https://github.com/jhrlovexh-del/orca-governor --skill assurance-arbiter
npx skills add https://github.com/jhrlovexh-del/orca-governor --skill brief-synth
```

Add `--global` or `--agent` the same way as for [Orca's own skills](https://orca.dev/docs/cli/skills). These names are not bundled with Orca, and `orca skills update` does not refresh them. Load each `SKILL.md` before an agent routes, checks sources, reviews a proposal, or writes a recap. Orca skills such as `orchestration` and `orca-cli` stay in charge of Runs, worktrees, and terminals.

### The library

From a checkout of `https://github.com/jhrlovexh-del/orca-governor`:

```bash
python -m unittest discover -s tests -p "test_*.py" -v
python examples/run_demo.py
```

The tests and the demo add `src` to `sys.path`. The module entry point needs `PYTHONPATH=src`, or `pip install -e .` when setuptools is available. After that, `orca-governor` is also a console script.

```bash
python -m orca_governor route examples/fixtures/passed_case.json
python -m orca_governor triage examples/fixtures/blocked_case.json
python -m orca_governor gate examples/fixtures/passed_case.json
python -m orca_governor pipeline examples/fixtures/blocked_case.json
python -m orca_governor demo
```

Public functions are `route`, `triage`, `arbitrate`, `commit`, `seal_verified`, and `synthesize`. A host saves the returned document, starts only the selected roles, and delivers the recap when it chooses to. The library never does those steps itself.

The demo prints a blocked case and a passed case. The blocked case keeps its state version. The passed case saves the next version and prints a short recap whose only claim is the verified sentence in that fixture.

## What changed in this repository

Documentation only:

- this page, for the boundary and how to opt in
- a short pointer in the root `README.md`

No TypeScript, Electron, native runtime, `package.json`, lockfile, or test changes. The library and the four skill contracts are not copied here, so they cannot drift from [orca-governor](https://github.com/jhrlovexh-del/orca-governor).
