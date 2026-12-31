import {slack} from './slack'
export async function replay(log){
 for(const mode of ['mirror','event'])for(const schedule of [true,false])await slack(mode,schedule,log)
 for(const kind of ['muted','blocked'])await slack('mirror',false,log,kind)
 for(const mode of ['mirror','event'])for(const kind of ['partial','pause','quit'])await slack(mode,false,log,kind)
}
