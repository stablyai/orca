# Server code in several files: sizing run

EXPLORATORY. It sizes the effect and finds costs. It proves no "no worse" claim, and nothing is judged on it.

Node server, Linux x64 and arm64, built like a release from main 3501a161685. Six servers side by side on each machine:

- `main`, and `same`, a second copy of it (shows the noise)
- `one`: main bundled by rolldown, all code in one file (shows what changing the bundler does alone)
- `split`: main bundled by rolldown, code that loads on use in its own files
- `trim`: main plus #88510
- `both`: `split` plus #88510

Two ways to start: `orca serve` and the SSH launch command. 20 start-only rounds, every other one without a compile cache. Then 4 full rounds, each new servers and profiles, read as private memory (Private_Dirty):

1. `idle`: 40 s after the last start, no client
2. `client`: a project, 4 terminals and one chat with a finished turn, 15 s later
3. `worked`: 1.2 million lines of output, 5 terminals opened and closed, a second chat turn
4. `rested`: 5 quiet minutes
5. `used`: after the first and second call of each method in `first.json`; the first call shows the wait for a file to load

The client is a script, not the desktop app, so which files a real desktop loads is measured separately.

Run 52446838930 was stopped before any of its numbers were read. Its split loaded the late files 3 seconds after start: the first HTTPS request needs undici, which sat among them. The next run measures a split without that, and keeps the late files open so replacing them is harmless.

Run 52450279415 measured nothing: a folder added to this directory broke the setup step in all 8 jobs. It is repeated with only that step fixed.

A first session of a real desktop over SSH (run 52452949658) loaded the features, shared and chat files as soon as it connected. The scripted client here does not, so for `split` and `both` the states from `client` to `rested` show less memory than a real desktop would.

## Second sizing: with and without the bundler option

Sizing run 52455387955 used the first grouping. Now, all from the same main:

- `split`: grouped by what a connected desktop uses, late files checked when they load, with rolldown's `onDemandWrapping`
- `plain`: the same without that option
- `both`: `split` plus #88510

40 start-only rounds instead of 20, because the question is a difference of about 50 ms at start. Beside it, real desktop sessions over SSH: 4 jobs, each app once per job in 4 balanced orders; and first installs, each app 8 times in 2 jobs.

Questions, written before the numbers: Are the costs at start and at first use gone against main, and is that also so without the option? Does `both` save anything clear over `split` with a desktop connected? "Clear" means the same sign in all 4 session jobs and a mean above the spread between them.
