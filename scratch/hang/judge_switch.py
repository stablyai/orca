"""Applies the part "Two desktops, two kinds of ssh" of RULE.md to the raw files. Usage: judge_switch.py <dir>"""
import glob, json, os, sys
from judge import finish, rows
from steps import STEPS

def judge(directory):
    events = rows(f'{directory}/events.jsonl')
    order = os.path.basename(directory).split('_', 1)[1].rsplit('-', 1)[0]
    names = next((e for e in events if e['kind'] == 'versions'), None)
    steps = [e for e in events if e['kind'] == 'step']
    bad = ['fault: ' + e['error'][:200] for e in events if e['kind'] == 'fault']
    if not names or len(steps) != len(STEPS[order]):
        return 'INVALID', {'steps': len(steps), 'bad': bad}
    which = {v: k for k, v in names.items() if k in ('bun1', 'node1', 'bun2', 'node2')}
    lost, seen, before = [], [], 'node1'
    for e, (who, action, wanted) in zip(steps, STEPS[order]):
        inside = rows(f"{directory}/step-{e['n']:02d}-{who}-{action}.jsonl")
        desktop = next((x for x in inside if x['kind'] == 'desktop'), {})
        reasons = [x['props'].get('reason') for x in inside if x['kind'] == 'event' and x['props'].get('phase') == 'skipped']
        label, now = f"{e['n']} {who} {action}", which.get(e['active'], e['active'])
        seen.append([label, now, len(e['new_starts']), *reasons])
        if e['code'] != 0 or any(x['kind'] in ('fault', 'unhandled') for x in inside): bad.append(f'{label}: script did not finish')
        if desktop.get('selection') != 'on': bad.append(f'{label}: switch not on')
        if desktop.get('systemSsh') is not (who[0] == 'S'): bad.append(f'{label}: wrong kind of ssh')
        if now != wanted: lost.append(f'{label}: {now} runs, not {wanted}')
        running = [which.get(s[0].replace('orcad-', '', 1)) for s in e['running']]
        if running != [wanted]: lost.append(f'{label}: processes {running}')
        # A server starts only in a step that changes the version, and then once.
        if len(e['new_starts']) != (1 if wanted != before else 0): lost.append(f"{label}: {len(e['new_starts'])} starts")
        kept_on_node = who[0] == 'S' and action == 'connect' and wanted == 'node' + who[1]
        if (reasons == ['system_ssh']) != kept_on_node: lost.append(f'{label}: telemetry reasons {reasons}')
        if any(x['kind'] == 'event' and not x['fits'] for x in inside): lost.append(f'{label}: event does not fit its schema')
        before = wanted
    return 'FAIL' if lost else 'INVALID' if bad else 'PASS', {'moves': sum(a[1] != b[1] for a, b in zip(seen, seen[1:])), 'not met': lost, 'bad': bad, 'seen': seen}

if __name__ == '__main__':
    verdicts = {}
    for d in sorted(glob.glob(sys.argv[1] + '/switch_*')):
        verdict, facts = judge(d)
        verdicts[os.path.basename(d)] = verdict
        print(f'{verdict:8} {os.path.basename(d):28} {json.dumps(facts)}')
    finish(verdicts, sys.argv[2:])
